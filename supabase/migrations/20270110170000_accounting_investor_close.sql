-- Accounting: investor closes after the first (docs/FUND_ACCOUNTING.md, section 6).
--
--   EQUALISATION   a new kind of capital event: what later owners pay earlier
--                  ones at a close (payers positive, receivers negative, adding
--                  to zero). It passes through the fund: a receivable from the
--                  payers and a payable to the receivers, cleared by the
--                  ordinary RECEIPT and PAYMENT events. It is not fund income.
--   accounting_post_investor_close   books every event of one close together,
--                  or none: the commitments admitted, the rebalancing call and
--                  return of capital, the equalisation and the fee catch-up.
--                  Each is an ordinary capital event that carries the close's
--                  key, so a close can be read and cancelled as its events.
--
-- The amounts are worked out by one interpreter (fund-accounting/closes.ts).
-- Safe to run again.

ALTER TABLE accounting.capital_events DROP CONSTRAINT IF EXISTS capital_events_kind_check;
ALTER TABLE accounting.capital_events ADD CONSTRAINT capital_events_kind_check
    CHECK (kind IN ('COMMITMENT', 'CALL', 'RECEIPT', 'DISTRIBUTION', 'PAYMENT', 'TRANSFER', 'EQUALISATION'));
COMMENT ON TABLE accounting.capital_events IS
    'The inputs to a fund''s owners'' subledger. lines: [{ interest, amount }] for COMMITMENT (a change, signed), CALL, RECEIPT, DISTRIBUTION and PAYMENT (positive) and EQUALISATION (payers positive, receivers negative, adding to zero); a TRANSFER names from, to and the fraction moved in detail. posts says a ledger event was booked with it (the capital part was kept here). A changed or cancelled event is a new version; superseded_at closes the old one.';

CREATE OR REPLACE FUNCTION public.accounting_post_capital_event(p_book_id UUID, p_kind TEXT, p_date DATE, p_lines JSONB, p_detail JSONB DEFAULT '{}'::JSONB, p_key TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_kind TEXT := upper(COALESCE(p_kind, ''));
    v_key TEXT := COALESCE(NULLIF(btrim(p_key), ''), lower(v_kind) || ':' || p_date::TEXT || ':' || left(gen_random_uuid()::TEXT, 8));
    v_detail JSONB := COALESCE(p_detail, '{}'::JSONB);
    v_lines JSONB := '[]'::JSONB;
    v_amount NUMERIC := 0;
    v_bad TEXT;
    v_keeper TEXT;
    v_posts BOOLEAN;
    v_current accounting.capital_events;
    v_ledger accounting.events;
    v_gl JSONB;
    v_role TEXT;
    v_name TEXT;
    v_id UUID;
    v_version INTEGER;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_kind NOT IN ('COMMITMENT', 'CALL', 'RECEIPT', 'DISTRIBUTION', 'PAYMENT', 'TRANSFER', 'EQUALISATION') THEN
        RAISE EXCEPTION 'A capital event is a COMMITMENT, CALL, RECEIPT, DISTRIBUTION, PAYMENT, TRANSFER or EQUALISATION.' USING ERRCODE = '22023';
    END IF;
    IF p_date IS NULL OR p_date > CURRENT_DATE THEN
        RAISE EXCEPTION 'Give the day of the event, not after today.' USING ERRCODE = '22023';
    END IF;

    IF v_kind = 'TRANSFER' THEN
        IF COALESCE(v_detail ->> 'from', '') = '' OR COALESCE(v_detail ->> 'to', '') = '' OR v_detail ->> 'from' = v_detail ->> 'to'
           OR (v_detail ->> 'fraction') IS NULL OR (v_detail ->> 'fraction')::NUMERIC <= 0 OR (v_detail ->> 'fraction')::NUMERIC > 1 THEN
            RAISE EXCEPTION 'A transfer names the interest it comes from, the one it goes to, and the fraction moved (above 0, up to 1).' USING ERRCODE = '22023';
        END IF;
        SELECT x.code INTO v_bad FROM (VALUES (upper(v_detail ->> 'from')), (upper(v_detail ->> 'to'))) x(code)
        WHERE NOT EXISTS (SELECT 1 FROM accounting.interests_now(p_book_id) i WHERE i.code = x.code AND i.status = 'ACTIVE') LIMIT 1;
        v_detail := v_detail || jsonb_build_object('from', upper(v_detail ->> 'from'), 'to', upper(v_detail ->> 'to'));
    ELSE
        IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
            RAISE EXCEPTION 'Give the amount for at least one interest.' USING ERRCODE = '22023';
        END IF;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('interest', code, 'amount', amount) ORDER BY code), '[]'::JSONB), COALESCE(SUM(amount), 0)
        INTO v_lines, v_amount
        FROM (SELECT upper(btrim(l ->> 'interest')) AS code, SUM(round((l ->> 'amount')::NUMERIC, 2)) AS amount
              FROM jsonb_array_elements(p_lines) l GROUP BY 1 HAVING SUM(round((l ->> 'amount')::NUMERIC, 2)) <> 0) s;
        IF jsonb_array_length(v_lines) = 0 THEN
            RAISE EXCEPTION 'Every amount is zero, so there is nothing to record.' USING ERRCODE = '22023';
        END IF;
        IF v_kind = 'EQUALISATION' THEN
            -- What later owners pay (positive) is what earlier owners receive (negative).
            IF v_amount <> 0 THEN
                RAISE EXCEPTION 'Equalisation moves between owners and must add to zero; it adds to %.', v_amount USING ERRCODE = '22023';
            END IF;
            SELECT SUM(GREATEST((l ->> 'amount')::NUMERIC, 0)) INTO v_amount FROM jsonb_array_elements(v_lines) l;
        ELSIF v_kind <> 'COMMITMENT' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE (l ->> 'amount')::NUMERIC < 0) THEN
            RAISE EXCEPTION 'Amounts are positive. To take an event back, cancel it.' USING ERRCODE = '22023';
        END IF;
        SELECT l ->> 'interest' INTO v_bad FROM jsonb_array_elements(v_lines) l
        WHERE NOT EXISTS (SELECT 1 FROM accounting.interests_now(p_book_id) i WHERE i.code = l ->> 'interest' AND i.status = 'ACTIVE') LIMIT 1;
    END IF;
    IF v_bad IS NOT NULL THEN
        RAISE EXCEPTION 'This book has no interest %.', v_bad USING ERRCODE = '22023';
    END IF;

    -- The ledger is booked only where the capital part is kept here. Otherwise the administrator's
    -- entries carry it (or nobody's do) and this event is the owners' record alone.
    SELECT k.kept_by INTO v_keeper FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = 'CAPITAL';
    v_gl := CASE WHEN v_kind = 'EQUALISATION'
        THEN jsonb_build_array(jsonb_build_object('role', 'CALL_RECEIVABLE', 'amount', v_amount), jsonb_build_object('role', 'DISTRIBUTION_PAYABLE', 'amount', -v_amount))
        ELSE accounting.capital_event_lines(v_kind, v_amount) END;
    v_posts := v_keeper = 'OURS' AND v_gl IS NOT NULL;
    IF v_posts THEN
        SELECT l ->> 'role' INTO v_role FROM jsonb_array_elements(v_gl) l WHERE accounting.role_account(v_client, p_book_id, l ->> 'role') IS NULL LIMIT 1;
        IF v_role IS NOT NULL THEN
            RAISE EXCEPTION 'No account is mapped for %. Map it in the chart of accounts first.', v_role USING ERRCODE = '22023';
        END IF;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.capital_events WHERE book_id = p_book_id AND event_key = v_key AND superseded_at IS NULL;
    IF FOUND AND v_current.kind <> v_kind THEN
        RAISE EXCEPTION 'That key is already a % on this book.', v_current.kind USING ERRCODE = '22023';
    END IF;
    IF FOUND AND v_current.status = 'ACTIVE' AND v_current.lines = v_lines AND v_current.effective_date = p_date AND v_current.detail - 'recordedByName' = v_detail THEN
        RETURN jsonb_build_object('id', v_current.id, 'key', v_key, 'version', v_current.version, 'changed', FALSE, 'posts', v_current.posts);
    END IF;
    IF FOUND THEN
        UPDATE accounting.capital_events SET superseded_at = clock_timestamp() WHERE id = v_current.id;
    END IF;
    v_version := COALESCE(v_current.version, 0) + 1;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    INSERT INTO accounting.capital_events (client_id, book_id, event_key, version, kind, effective_date, amount, lines, detail, posts, recorded_by)
    VALUES (v_client, p_book_id, v_key, v_version, v_kind, p_date, v_amount, v_lines, v_detail || jsonb_build_object('recordedByName', v_name), v_posts, auth.uid())
    RETURNING id INTO v_id;

    -- The ledger event, versioned the same way.
    SELECT * INTO v_ledger FROM accounting.events WHERE book_id = p_book_id AND event_key = 'capital:' || v_key AND superseded_at IS NULL;
    IF FOUND THEN
        UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_ledger.id;
    END IF;
    IF v_posts OR v_ledger.id IS NOT NULL THEN
        INSERT INTO accounting.events (
            client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
            currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
        ) VALUES (
            v_client, p_book_id, NULL, 'capital:' || v_key, COALESCE(v_ledger.version, 0) + 1, 'MANUAL', p_date, p_date, v_amount, NULL,
            'USD', jsonb_build_object('lines', COALESCE(v_gl, v_ledger.detail -> 'lines'), 'kind', v_kind, 'owners', v_lines, 'description', v_detail ->> 'note'),
            'CAPITAL', v_key, left(initcap(v_kind) || COALESCE(': ' || NULLIF(v_detail ->> 'note', ''), ''), 200),
            CASE WHEN v_posts THEN 'ACTIVE' ELSE 'CANCELLED' END, md5(v_lines::TEXT || p_date::TEXT || v_kind), auth.uid()
        );
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('id', v_id, 'key', v_key, 'version', v_version, 'changed', TRUE, 'posts', v_posts);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) IS
    'Records a capital event on a book: COMMITMENT (lines are signed changes), CALL, RECEIPT, DISTRIBUTION, PAYMENT (lines [{ interest, amount }], positive), TRANSFER (detail from, to, fraction) or EQUALISATION (what later owners pay earlier ones at an investor close: payers positive, receivers negative, adding to zero; owed through the fund). Where the capital part is kept here it books the ledger event too: a call is a receivable from the owners and contributed capital, a receipt clears it to cash, a distribution is a payable, a payment clears it. Giving the key of an event again replaces it with a new version. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_post_investor_close(p_book_id UUID, p_date DATE, p_events JSONB, p_detail JSONB DEFAULT '{}'::JSONB, p_key TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_key TEXT := COALESCE(NULLIF(btrim(p_key), ''), 'close:' || p_date::TEXT || ':' || left(gen_random_uuid()::TEXT, 8));
    v_event JSONB;
    v_n INTEGER := 0;
    v_out JSONB := '[]'::JSONB;
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' OR jsonb_array_length(p_events) = 0 THEN
        RAISE EXCEPTION 'The close books nothing.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.capital_events e WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.status = 'ACTIVE' AND e.detail ->> 'closeKey' = v_key) THEN
        RAISE EXCEPTION 'That close is already booked. Cancel its events to book it again.' USING ERRCODE = '22023';
    END IF;
    -- One transaction: an event that is refused takes the whole close with it.
    FOR v_event IN SELECT * FROM jsonb_array_elements(p_events) LOOP
        v_n := v_n + 1;
        v_out := v_out || public.accounting_post_capital_event(
            p_book_id, v_event ->> 'kind', p_date, v_event -> 'lines',
            COALESCE(v_event -> 'detail', '{}'::JSONB) || jsonb_build_object('closeKey', v_key, 'close', COALESCE(p_detail, '{}'::JSONB)),
            v_key || ':' || v_n::TEXT);
    END LOOP;
    RETURN jsonb_build_object('key', v_key, 'events', v_out);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_investor_close(UUID, DATE, JSONB, JSONB, TEXT) IS
    'Books an investor close as its capital events, all or none: events [{ kind, lines, detail }] in order (the commitments admitted, the rebalancing call and return of capital, the equalisation, the fee catch-up). Each event carries the close''s key in detail.closeKey. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_post_investor_close(UUID, DATE, JSONB, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_investor_close(UUID, DATE, JSONB, JSONB, TEXT) TO authenticated;

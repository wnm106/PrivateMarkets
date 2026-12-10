-- Accounting: a fund's owners. Classes, interests, the capital events and the
-- owners' subledger they make (docs/FUND_ACCOUNTING.md, section 4).
--
--   accounting.fund_classes    the terms a group of interests share: how
--                              ownership is measured, the management fee (or
--                              none), whether it pays or receives carry, and the
--                              investments it takes part in (a tracking class).
--   accounting.interests       one owner's holding in one class of a book. The
--                              owner is a record (an investor, a feeder fund, the
--                              general partner) or a name. An interest can carry
--                              its own fee rate and the investments it is excused
--                              from.
--   accounting.capital_events  the only inputs to the owners' subledger:
--                              COMMITMENT, CALL, RECEIPT, DISTRIBUTION, PAYMENT
--                              and TRANSFER, each with its lines by interest.
--                              Versioned like the event log; cancelling writes a
--                              CANCELLED version with a reason.
--   accounting_set_fund_class, accounting_set_interest
--   accounting_post_capital_event   records an event. Where the capital part is
--                              kept here it also books the ledger event (a call
--                              is a receivable from the owners, a distribution a
--                              payable to them); where the administrator keeps
--                              it, or nobody does, the event is kept as a record
--                              only, so the ledger is never booked twice.
--   accounting_cancel_capital_event
--   accounting_capital         a book's classes, interests and events to a day,
--                              the ledger balances the subledger must agree to,
--                              and the period's result by account.
--
-- The subledger itself (each owner's commitment, called, unfunded, capital) is
-- worked out by one interpreter (fund-accounting/capital.ts); this file keeps
-- the records and the rules. Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.fund_classes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,39}$'),
    name TEXT NOT NULL,
    measure TEXT NOT NULL DEFAULT 'CAPITAL' CHECK (measure IN ('CAPITAL', 'UNITS')),
    fee_rate NUMERIC(9,6) CHECK (fee_rate IS NULL OR (fee_rate >= 0 AND fee_rate <= 1)),
    fee_base TEXT NOT NULL DEFAULT 'COMMITMENT' CHECK (fee_base IN ('COMMITMENT', 'CAPITAL')),
    carry TEXT NOT NULL DEFAULT 'PAYS' CHECK (carry IN ('PAYS', 'NONE', 'RECEIVES')),
    investments UUID[],
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ENDED')),
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_fund_classes_book ON accounting.fund_classes (book_id, code, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_fund_classes_client ON accounting.fund_classes (client_id);
ALTER TABLE accounting.fund_classes ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.fund_classes IS
    'A class of a fund''s owners and the terms its interests share: how ownership is measured, the yearly management fee rate (null for none) and its base, whether the class pays or receives carry, and the investments it takes part in (null for all). Append-only; the newest row for a book and code wins.';

CREATE TABLE IF NOT EXISTS accounting.interests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,39}$'),
    owner_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE SET NULL,
    owner_name TEXT NOT NULL,
    owner_kind TEXT NOT NULL DEFAULT 'INVESTOR' CHECK (owner_kind IN ('INVESTOR', 'FEEDER', 'GENERAL_PARTNER', 'AFFILIATE', 'OTHER')),
    class_code TEXT NOT NULL,
    fee_override BOOLEAN NOT NULL DEFAULT FALSE,
    fee_rate NUMERIC(9,6) CHECK (fee_rate IS NULL OR (fee_rate >= 0 AND fee_rate <= 1)),
    excused UUID[] NOT NULL DEFAULT '{}',
    admitted_on DATE,
    note TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ENDED')),
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_interests_book ON accounting.interests (book_id, code, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_interests_owner ON accounting.interests (owner_id);
CREATE INDEX IF NOT EXISTS idx_accounting_interests_client ON accounting.interests (client_id);
ALTER TABLE accounting.interests ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.interests IS
    'One owner''s holding in one class of a book. The owner is a record (an investor, a feeder fund, the general partner) or a name. fee_override with fee_rate is a side letter rate that outranks the class''s (null for no fee); excused lists the investments the interest takes no part in. Append-only; the newest row for a book and code wins.';

CREATE TABLE IF NOT EXISTS accounting.capital_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    kind TEXT NOT NULL CHECK (kind IN ('COMMITMENT', 'CALL', 'RECEIPT', 'DISTRIBUTION', 'PAYMENT', 'TRANSFER')),
    effective_date DATE NOT NULL,
    amount NUMERIC(20,2) NOT NULL DEFAULT 0,
    lines JSONB NOT NULL DEFAULT '[]'::JSONB,
    detail JSONB NOT NULL DEFAULT '{}'::JSONB,
    posts BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
    superseded_at TIMESTAMPTZ,
    recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_accounting_capital_events_live ON accounting.capital_events (book_id, event_key) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_accounting_capital_events_book ON accounting.capital_events (book_id, effective_date);
CREATE INDEX IF NOT EXISTS idx_accounting_capital_events_client ON accounting.capital_events (client_id);
ALTER TABLE accounting.capital_events ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.capital_events IS
    'The inputs to a fund''s owners'' subledger. lines: [{ interest, amount }] for COMMITMENT (a change, signed), CALL, RECEIPT, DISTRIBUTION and PAYMENT (positive); a TRANSFER names from, to and the fraction moved in detail. posts says a ledger event was booked with it (the capital part was kept here). A changed or cancelled event is a new version; superseded_at closes the old one.';

DROP TRIGGER IF EXISTS trg_accounting_fund_classes_append_only ON accounting.fund_classes;
CREATE TRIGGER trg_accounting_fund_classes_append_only
    BEFORE UPDATE OR DELETE ON accounting.fund_classes
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();
DROP TRIGGER IF EXISTS trg_accounting_interests_append_only ON accounting.interests;
CREATE TRIGGER trg_accounting_interests_append_only
    BEFORE UPDATE OR DELETE ON accounting.interests
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();
DROP TRIGGER IF EXISTS trg_accounting_capital_events_append_only ON accounting.capital_events;
CREATE TRIGGER trg_accounting_capital_events_append_only
    BEFORE UPDATE OR DELETE ON accounting.capital_events
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();

-- The newest row of each class and each interest of a book.
CREATE OR REPLACE FUNCTION accounting.fund_classes_now(p_book_id UUID)
RETURNS SETOF accounting.fund_classes
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT DISTINCT ON (code) * FROM accounting.fund_classes WHERE book_id = p_book_id ORDER BY code, set_at DESC;
$$;
REVOKE ALL ON FUNCTION accounting.fund_classes_now(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.interests_now(p_book_id UUID)
RETURNS SETOF accounting.interests
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT DISTINCT ON (code) * FROM accounting.interests WHERE book_id = p_book_id ORDER BY code, set_at DESC;
$$;
REVOKE ALL ON FUNCTION accounting.interests_now(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_fund_class(p_book_id UUID, p_class JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_code TEXT := upper(btrim(COALESCE(p_class ->> 'code', '')));
    v_name TEXT := NULLIF(btrim(COALESCE(p_class ->> 'name', '')), '');
    v_measure TEXT := upper(COALESCE(NULLIF(p_class ->> 'measure', ''), 'CAPITAL'));
    v_fee_base TEXT := upper(COALESCE(NULLIF(p_class ->> 'feeBase', ''), 'COMMITMENT'));
    v_carry TEXT := upper(COALESCE(NULLIF(p_class ->> 'carry', ''), 'PAYS'));
    v_status TEXT := upper(COALESCE(NULLIF(p_class ->> 'status', ''), 'ACTIVE'));
    v_fee NUMERIC := NULLIF(p_class ->> 'feeRate', '')::NUMERIC;
    v_investments UUID[];
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_code !~ '^[A-Z0-9][A-Z0-9_.-]{0,39}$' OR v_name IS NULL THEN
        RAISE EXCEPTION 'A class needs a short code (letters, digits, dot, dash) and a name.' USING ERRCODE = '22023';
    END IF;
    IF v_measure NOT IN ('CAPITAL', 'UNITS') OR v_fee_base NOT IN ('COMMITMENT', 'CAPITAL') OR v_carry NOT IN ('PAYS', 'NONE', 'RECEIVES') OR v_status NOT IN ('ACTIVE', 'ENDED') THEN
        RAISE EXCEPTION 'Ownership is measured by CAPITAL or UNITS, the fee is on COMMITMENT or CAPITAL, and carry is PAYS, NONE or RECEIVES.' USING ERRCODE = '22023';
    END IF;
    IF v_fee IS NOT NULL AND (v_fee < 0 OR v_fee > 1) THEN
        RAISE EXCEPTION 'Give the yearly fee rate as a fraction, such as 0.02, or leave it empty for a class that pays none.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_class -> 'investments') = 'array' THEN
        SELECT array_agg(value::UUID) INTO v_investments FROM jsonb_array_elements_text(p_class -> 'investments');
    END IF;
    IF v_status = 'ENDED' AND EXISTS (SELECT 1 FROM accounting.interests_now(p_book_id) i WHERE i.class_code = v_code AND i.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'Interests are still in this class. End or move them first.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.fund_classes (client_id, book_id, code, name, measure, fee_rate, fee_base, carry, investments, status, set_by)
    VALUES (v_client, p_book_id, v_code, v_name, v_measure, v_fee, v_fee_base, v_carry, v_investments, v_status, auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'code', v_code);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_fund_class(UUID, JSONB) IS
    'Records or changes a class of a book''s owners: { code, name, measure (CAPITAL or UNITS), feeRate (a yearly fraction, or null for none), feeBase (COMMITMENT or CAPITAL), carry (PAYS, NONE, RECEIVES), investments (ids, or null for all), status }. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_set_fund_class(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_fund_class(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_set_interest(p_book_id UUID, p_interest JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_code TEXT := upper(btrim(COALESCE(p_interest ->> 'code', '')));
    v_owner UUID := NULLIF(p_interest ->> 'ownerId', '')::UUID;
    v_name TEXT := NULLIF(btrim(COALESCE(p_interest ->> 'ownerName', '')), '');
    v_kind TEXT := upper(COALESCE(NULLIF(p_interest ->> 'ownerKind', ''), 'INVESTOR'));
    v_class TEXT := upper(btrim(COALESCE(p_interest ->> 'classCode', '')));
    v_status TEXT := upper(COALESCE(NULLIF(p_interest ->> 'status', ''), 'ACTIVE'));
    v_override BOOLEAN := COALESCE((p_interest ->> 'feeOverride')::BOOLEAN, FALSE);
    v_fee NUMERIC := NULLIF(p_interest ->> 'feeRate', '')::NUMERIC;
    v_excused UUID[] := '{}';
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_code !~ '^[A-Z0-9][A-Z0-9_.-]{0,39}$' OR v_name IS NULL THEN
        RAISE EXCEPTION 'An interest needs a short code (letters, digits, dot, dash) and its owner''s name.' USING ERRCODE = '22023';
    END IF;
    IF v_kind NOT IN ('INVESTOR', 'FEEDER', 'GENERAL_PARTNER', 'AFFILIATE', 'OTHER') OR v_status NOT IN ('ACTIVE', 'ENDED') THEN
        RAISE EXCEPTION 'The owner is an INVESTOR, a FEEDER, the GENERAL_PARTNER, an AFFILIATE or OTHER.' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.fund_classes_now(p_book_id) c WHERE c.code = v_class AND c.status = 'ACTIVE') THEN
        RAISE EXCEPTION 'This book has no class %. Add the class first.', v_class USING ERRCODE = '22023';
    END IF;
    IF v_owner IS NOT NULL AND (v_owner = p_book_id OR accounting.client_of(v_owner) IS DISTINCT FROM v_client) THEN
        RAISE EXCEPTION 'The owner is not a record of this client, or is the book itself.' USING ERRCODE = '22023';
    END IF;
    IF v_fee IS NOT NULL AND (v_fee < 0 OR v_fee > 1) THEN
        RAISE EXCEPTION 'Give the yearly fee rate as a fraction, such as 0.015.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_interest -> 'excused') = 'array' THEN
        SELECT COALESCE(array_agg(value::UUID), '{}') INTO v_excused FROM jsonb_array_elements_text(p_interest -> 'excused');
    END IF;
    INSERT INTO accounting.interests (client_id, book_id, code, owner_id, owner_name, owner_kind, class_code, fee_override, fee_rate, excused, admitted_on, note, status, set_by)
    VALUES (v_client, p_book_id, v_code, v_owner, v_name, v_kind, v_class, v_override, CASE WHEN v_override THEN v_fee END, v_excused,
            NULLIF(p_interest ->> 'admittedOn', '')::DATE, NULLIF(btrim(COALESCE(p_interest ->> 'note', '')), ''), v_status, auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'code', v_code);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_interest(UUID, JSONB) IS
    'Records or changes one owner''s interest in a class of a book: { code, ownerName, ownerId (a record, optional), ownerKind (INVESTOR, FEEDER, GENERAL_PARTNER, AFFILIATE, OTHER), classCode, feeOverride with feeRate (a side letter rate; null for no fee), excused (investment ids), admittedOn, note, status }. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_set_interest(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_interest(UUID, JSONB) TO authenticated;

-- The ledger lines a capital event books, by role, debit positive. Null for an event that books nothing.
CREATE OR REPLACE FUNCTION accounting.capital_event_lines(p_kind TEXT, p_amount NUMERIC)
RETURNS JSONB
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE p_kind
        WHEN 'CALL' THEN jsonb_build_array(jsonb_build_object('role', 'CALL_RECEIVABLE', 'amount', p_amount), jsonb_build_object('role', 'CONTRIBUTED_CAPITAL', 'amount', -p_amount))
        WHEN 'RECEIPT' THEN jsonb_build_array(jsonb_build_object('role', 'CASH', 'amount', p_amount), jsonb_build_object('role', 'CALL_RECEIVABLE', 'amount', -p_amount))
        WHEN 'DISTRIBUTION' THEN jsonb_build_array(jsonb_build_object('role', 'CAPITAL_DISTRIBUTIONS', 'amount', p_amount), jsonb_build_object('role', 'DISTRIBUTION_PAYABLE', 'amount', -p_amount))
        WHEN 'PAYMENT' THEN jsonb_build_array(jsonb_build_object('role', 'DISTRIBUTION_PAYABLE', 'amount', p_amount), jsonb_build_object('role', 'CASH', 'amount', -p_amount))
    END;
$$;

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
    IF v_kind NOT IN ('COMMITMENT', 'CALL', 'RECEIPT', 'DISTRIBUTION', 'PAYMENT', 'TRANSFER') THEN
        RAISE EXCEPTION 'A capital event is a COMMITMENT, CALL, RECEIPT, DISTRIBUTION, PAYMENT or TRANSFER.' USING ERRCODE = '22023';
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
        IF v_kind <> 'COMMITMENT' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE (l ->> 'amount')::NUMERIC < 0) THEN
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
    v_gl := accounting.capital_event_lines(v_kind, v_amount);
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
    'Records a capital event on a book: COMMITMENT (lines are signed changes), CALL, RECEIPT, DISTRIBUTION, PAYMENT (lines [{ interest, amount }], positive) or TRANSFER (detail from, to, fraction). Where the capital part is kept here it books the ledger event too: a call is a receivable from the owners and contributed capital, a receipt clears it to cash, a distribution is a payable, a payment clears it. Giving the key of an event again replaces it with a new version. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_capital_event(UUID, TEXT, DATE, JSONB, JSONB, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_cancel_capital_event(p_book_id UUID, p_key TEXT, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_current accounting.capital_events;
    v_ledger accounting.events;
    v_reason TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_name TEXT;
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Say why the event is cancelled.' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.capital_events WHERE book_id = p_book_id AND event_key = p_key AND superseded_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such capital event on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_current.status = 'CANCELLED' THEN
        RAISE EXCEPTION 'This event is already cancelled.' USING ERRCODE = '22023';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    UPDATE accounting.capital_events SET superseded_at = clock_timestamp() WHERE id = v_current.id;
    INSERT INTO accounting.capital_events (client_id, book_id, event_key, version, kind, effective_date, amount, lines, detail, posts, status, recorded_by)
    VALUES (v_current.client_id, p_book_id, p_key, v_current.version + 1, v_current.kind, v_current.effective_date, v_current.amount, v_current.lines,
            v_current.detail || jsonb_build_object('cancelReason', v_reason, 'cancelledByName', v_name, 'cancelledAt', clock_timestamp()), FALSE, 'CANCELLED', auth.uid());
    SELECT * INTO v_ledger FROM accounting.events WHERE book_id = p_book_id AND event_key = 'capital:' || p_key AND superseded_at IS NULL;
    IF FOUND AND v_ledger.status = 'ACTIVE' THEN
        UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_ledger.id;
        INSERT INTO accounting.events (
            client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
            currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
        ) VALUES (
            v_ledger.client_id, p_book_id, NULL, v_ledger.event_key, v_ledger.version + 1, 'MANUAL', v_ledger.effective_date, v_ledger.settle_date, v_ledger.amount, NULL,
            v_ledger.currency, v_ledger.detail || jsonb_build_object('cancelReason', v_reason), 'CAPITAL', v_ledger.source_id, v_ledger.source_label,
            'CANCELLED', md5(v_ledger.detail::TEXT || 'cancelled'), auth.uid()
        );
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('key', p_key, 'status', 'CANCELLED');
END;
$$;
COMMENT ON FUNCTION public.accounting_cancel_capital_event(UUID, TEXT, TEXT) IS
    'Cancels a capital event with a reason. Every version is kept; where it booked a ledger event, the next run takes it out of open days and reverses it in the first open day where its day is locked. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_cancel_capital_event(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_cancel_capital_event(UUID, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_capital(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to,
        'canManage', accounting.can_manage(p_book_id),
        'keptBy', (SELECT k.kept_by FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = 'CAPITAL'),
        'classes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', c.code, 'name', c.name, 'measure', c.measure, 'feeRate', c.fee_rate, 'feeBase', c.fee_base,
                                                'carry', c.carry, 'investments', c.investments, 'status', c.status) ORDER BY c.code)
            FROM accounting.fund_classes_now(p_book_id) c
        ), '[]'::JSONB),
        'interests', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', i.code, 'ownerId', i.owner_id, 'ownerName', i.owner_name, 'ownerKind', i.owner_kind, 'classCode', i.class_code,
                                                'feeOverride', i.fee_override, 'feeRate', i.fee_rate, 'excused', i.excused, 'admittedOn', i.admitted_on,
                                                'note', i.note, 'status', i.status) ORDER BY i.code)
            FROM accounting.interests_now(p_book_id) i
        ), '[]'::JSONB),
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('key', e.event_key, 'version', e.version, 'kind', e.kind, 'date', e.effective_date, 'amount', e.amount,
                                                'lines', e.lines, 'detail', e.detail, 'posts', e.posts, 'status', e.status, 'recordedAt', e.recorded_at)
                             ORDER BY e.effective_date, e.recorded_at)
            FROM accounting.capital_events e
            WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.effective_date <= p_to
        ), '[]'::JSONB),
        -- What the ledger holds on the accounts the subledger must agree to, on this basis, to the day.
        'ledger', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('role', r.role, 'account', r.account, 'balance', COALESCE((
                SELECT SUM(jl.amount) FROM accounting.journal_entries je JOIN accounting.journal_lines jl ON jl.entry_id = je.id
                WHERE je.book_id = p_book_id AND je.basis_code = p_basis_code AND je.as_known_run IS NULL AND je.accounting_date <= p_to AND jl.account_code = r.account
            ), 0)) ORDER BY r.n)
            FROM (SELECT x.role, x.n, accounting.role_account(v_client, p_book_id, x.role) AS account
                  FROM unnest(ARRAY['CALL_RECEIVABLE', 'CONTRIBUTED_CAPITAL', 'CAPITAL_DISTRIBUTIONS', 'DISTRIBUTION_PAYABLE', 'MANAGEMENT_FEE_EXPENSE']) WITH ORDINALITY x(role, n)) r
        ), '[]'::JSONB),
        'figures', accounting.investee_figures(v_client, p_book_id, p_basis_code, p_from, p_to)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_capital(UUID, TEXT, DATE, DATE) IS
    'A book''s owners to a day: its classes and interests, every live capital event to the day with its lines by interest, the ledger balance of each account the owners'' subledger must agree to on the basis, and the book''s net assets and result by account for the period.';
REVOKE ALL ON FUNCTION public.accounting_capital(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_capital(UUID, TEXT, DATE, DATE) TO authenticated;

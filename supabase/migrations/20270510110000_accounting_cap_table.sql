-- Accounting: the investing entity's cap table (docs/FUND_ACCOUNTING.md, section 3).
--
-- An entity's cap table is read from what its book already keeps: its borrowings (Financing), its
-- owners and their capital accounts (Capital), and the entities that hold it (Structure). Nothing
-- is captured twice. This file adds the two things those records could not say:
--
--   * Who an owner is, beyond an investor, a feeder, the general partner or an affiliate: a
--     co-invest vehicle, an employee co-invest plan, the sponsor, or management. The owner kinds an
--     interest may carry are widened; nothing else about an interest changes.
--   * accounting.sell_down_plans   a plan to sell part of an interest on: the rest of a bridge, or
--                                  equity warehoused for co-investors. The fraction still to sell,
--                                  the day it is due and who it is meant for. Append-only; the
--                                  newest row for a book and interest stands, and a fraction of 0
--                                  ends the plan. The sale itself is a TRANSFER capital event,
--                                  which moves the capital; the plan books nothing.
--   * accounting_set_sell_down     records or changes a plan. Needs accounting.manage.
--   * accounting_sell_downs        the plans in force for a book.
--
-- Safe to run again.

ALTER TABLE accounting.interests DROP CONSTRAINT IF EXISTS interests_owner_kind_check;
ALTER TABLE accounting.interests ADD CONSTRAINT interests_owner_kind_check
    CHECK (owner_kind IN ('INVESTOR', 'FEEDER', 'GENERAL_PARTNER', 'AFFILIATE', 'CO_INVEST', 'EMPLOYEE', 'SPONSOR', 'MANAGEMENT', 'OTHER'));

-- The same function as 20270110160000, with the wider list of owner kinds.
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
    IF v_kind NOT IN ('INVESTOR', 'FEEDER', 'GENERAL_PARTNER', 'AFFILIATE', 'CO_INVEST', 'EMPLOYEE', 'SPONSOR', 'MANAGEMENT', 'OTHER') OR v_status NOT IN ('ACTIVE', 'ENDED') THEN
        RAISE EXCEPTION 'The owner is an INVESTOR, a FEEDER, the GENERAL_PARTNER, an AFFILIATE, a CO_INVEST vehicle, an EMPLOYEE plan, the SPONSOR, MANAGEMENT or OTHER.' USING ERRCODE = '22023';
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
    'Records or changes one owner''s interest in a class of a book: { code, ownerName, ownerId (a record, optional), ownerKind (INVESTOR, FEEDER, GENERAL_PARTNER, AFFILIATE, CO_INVEST, EMPLOYEE, SPONSOR, MANAGEMENT, OTHER), classCode, feeOverride with feeRate (a side letter rate; null for no fee), excused (investment ids), admittedOn, note, status }. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_set_interest(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_interest(UUID, JSONB) TO authenticated;

CREATE TABLE IF NOT EXISTS accounting.sell_down_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    interest_code TEXT NOT NULL,
    fraction NUMERIC(12,10) NOT NULL CHECK (fraction >= 0 AND fraction <= 1),
    due_on DATE,
    to_name TEXT,
    bridge BOOLEAN NOT NULL DEFAULT FALSE,
    note TEXT,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_sell_down_plans_book ON accounting.sell_down_plans (book_id, interest_code, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_sell_down_plans_client ON accounting.sell_down_plans (client_id);
ALTER TABLE accounting.sell_down_plans ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.sell_down_plans IS
    'A plan to sell part of one owner''s interest in a book on: the fraction of the interest still to sell, the day it is due, who it is meant for, and whether the interest is a bridge. Append-only; the newest row for a book and interest stands, and a fraction of 0 ends the plan. It books nothing: the sale is a TRANSFER capital event.';

DROP TRIGGER IF EXISTS trg_accounting_sell_down_plans_append_only ON accounting.sell_down_plans;
CREATE TRIGGER trg_accounting_sell_down_plans_append_only
    BEFORE UPDATE OR DELETE ON accounting.sell_down_plans
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();

CREATE OR REPLACE FUNCTION public.accounting_set_sell_down(p_book_id UUID, p_interest_code TEXT, p_fraction NUMERIC, p_due_on DATE DEFAULT NULL, p_to_name TEXT DEFAULT NULL, p_bridge BOOLEAN DEFAULT FALSE, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_code TEXT := upper(btrim(COALESCE(p_interest_code, '')));
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounting.interests_now(p_book_id) i WHERE i.code = v_code) THEN
        RAISE EXCEPTION 'This book has no interest %. Add the owner under Capital first.', v_code USING ERRCODE = '22023';
    END IF;
    IF p_fraction IS NULL OR p_fraction < 0 OR p_fraction > 1 THEN
        RAISE EXCEPTION 'Give the part of the interest still to sell as a fraction from 0 to 1. 0 ends the plan.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.sell_down_plans (client_id, book_id, interest_code, fraction, due_on, to_name, bridge, note, set_by)
    VALUES (v_client, p_book_id, v_code, p_fraction, p_due_on, NULLIF(btrim(COALESCE(p_to_name, '')), ''), COALESCE(p_bridge, FALSE),
            NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'interest', v_code, 'fraction', p_fraction);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_sell_down(UUID, TEXT, NUMERIC, DATE, TEXT, BOOLEAN, TEXT) IS
    'Records or changes the plan to sell part of an interest on: the fraction of the interest still to sell (0 ends the plan), the day it is due, who it is meant for, and whether the interest is a bridge. It books nothing. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_set_sell_down(UUID, TEXT, NUMERIC, DATE, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_sell_down(UUID, TEXT, NUMERIC, DATE, TEXT, BOOLEAN, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_sell_downs(p_book_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'canManage', accounting.can_manage(p_book_id),
        'plans', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('interest', p.interest_code, 'fraction', p.fraction, 'dueOn', p.due_on, 'toName', p.to_name,
                                                'bridge', p.bridge, 'note', p.note, 'setAt', p.set_at, 'setByName', NULL) ORDER BY p.interest_code)
            FROM (
                SELECT DISTINCT ON (interest_code) * FROM accounting.sell_down_plans
                WHERE book_id = p_book_id ORDER BY interest_code, set_at DESC
            ) p
            WHERE p.fraction > 0
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_sell_downs(UUID) IS
    'The sell-down plans in force for a book: for each interest with part still to sell, the fraction, the day it is due, who it is meant for and whether it is a bridge.';
REVOKE ALL ON FUNCTION public.accounting_sell_downs(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_sell_downs(UUID) TO authenticated;

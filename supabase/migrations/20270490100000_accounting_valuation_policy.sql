-- The valuation policy: what a mark does on a basis.
--
-- A basis carried every mark at value. A tax ledger does not: it keeps an investment at cost, or at
-- cost written down to a lower value, and books a gain only when it is realized. That is now a policy
-- like lot relief, VALUATION (FAIR_VALUE, LOWER_OF_COST, NONE), read by the engine through the same
-- resolver (policies.ts) and set for the client, a book, a facility or one position.
-- docs/INVESTMENT_ACCOUNTING.md, "IFRS and tax ledgers".
--
-- The key, the IFRS and Luxembourg tax bases, their rules and their starting policies are records, in
-- supabase/seed/accounting_standard.sql. This migration only lets the setter take the new policy.

-- As in 20261213140000, with VALUATION.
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
    v_record UUID := COALESCE(p_position_id, p_security_id, p_book_id);
    v_attribute UUID;
BEGIN
    IF p_policy_key NOT IN ('LOT_RELIEF', 'PAYDOWN_RELIEF', 'AMORTIZATION_METHOD', 'AMORTIZATION_RECAST', 'TRADE_RECOGNITION', 'VALUATION') THEN
        RAISE EXCEPTION 'There is no policy %.', p_policy_key USING ERRCODE = '22023';
    END IF;
    IF (p_policy_key IN ('LOT_RELIEF', 'PAYDOWN_RELIEF')
            AND v_value NOT IN ('FIFO', 'LIFO', 'HIGHEST_COST', 'LOWEST_COST', 'AVERAGE', 'PRO_RATA', 'SPECIFIC', 'LOWEST_TAX'))
        OR (p_policy_key = 'AMORTIZATION_METHOD' AND v_value NOT IN ('EFFECTIVE_INTEREST', 'STRAIGHT_LINE', 'NONE'))
        OR (p_policy_key = 'AMORTIZATION_RECAST' AND v_value NOT IN ('PROSPECTIVE', 'RETROSPECTIVE'))
        OR (p_policy_key = 'TRADE_RECOGNITION' AND v_value NOT IN ('TRADE_DATE', 'SETTLE_DATE'))
        OR (p_policy_key = 'VALUATION' AND v_value NOT IN ('FAIR_VALUE', 'LOWER_OF_COST', 'NONE')) THEN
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

    -- A book's, a facility's or a position's own election is a dated value on that record
    -- (ACCT_<BASIS>_<POLICY>), read as known at the run's knowledge like every other input.
    IF v_record IS NOT NULL THEN
        SELECT id INTO v_attribute FROM metadata_register.attribute_register
        WHERE attribute_code = accounting.measure_attribute(p_basis_code, p_policy_key);
        IF v_attribute IS NULL THEN
            RAISE EXCEPTION 'The % elections are not registered (supabase/seed/accounting_standard.sql).', p_basis_code USING ERRCODE = '22023';
        END IF;
        RETURN golden_master.write_value(v_record, v_attribute,
            (SELECT id FROM entity_instances.source_registry WHERE source_code = 'MANUAL'),
            COALESCE(p_valid_from, DATE '1900-01-01'), jsonb_build_object('golden_value', v_value));
    END IF;

    -- The client's own policy. The clock, not the transaction's start: two settings in one
    -- transaction keep their order.
    INSERT INTO accounting.policies (client_id, basis_code, policy_key, value, book_id, position_id, security_id, valid_from, created_by, created_at)
    VALUES (v_client, p_basis_code, p_policy_key, v_value, p_book_id, p_position_id, p_security_id, COALESCE(p_valid_from, DATE '1900-01-01'), auth.uid(), clock_timestamp())
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_policy(TEXT, TEXT, TEXT, UUID, UUID, DATE, UUID, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

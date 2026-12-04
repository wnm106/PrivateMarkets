-- Elections on the record they are for.
--
-- A policy set for a book, a facility (its security) or one position is now a dated attribute on that
-- record, ACCT_<BASIS>_<POLICY> (lot relief, paydown relief, amortization, amortization recast, trade
-- recognition), so it is kept bitemporally like every other input: a run as known at an earlier time
-- reads the elections as known then, and the record page shows them. A policy for the whole client stays
-- a row in accounting.policies. The engine reads both through one resolver (policies.ts): the narrowest
-- in force wins, then the latest valid-from. docs/INVESTMENT_ACCOUNTING.md, "Policies".
--
--   1. accounting.policy_keys: the elections, as data (records in supabase/seed/accounting_standard.sql).
--   2. accounting.register_basis_elections(basis): one STRING attribute per basis and election, on the
--      fund, position and security templates. The seed calls it for every basis; a basis added later
--      registers its own (trigger on accounting.bases).
--   3. accounting_set_policy: with a record, writes the attribute from its valid-from (MANUAL source);
--      without one, as before. Choices are checked as before.
--
-- Hosted has no record-level rows in accounting.policies, so nothing moves. Any that exist are still read.

CREATE TABLE IF NOT EXISTS accounting.policy_keys (
    code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
    label TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    display_order INTEGER NOT NULL DEFAULT 0
);
COMMENT ON TABLE accounting.policy_keys IS
    'The elections a book, facility or position can make per basis; each is an attribute ACCT_<BASIS>_<CODE>.';
ALTER TABLE accounting.policy_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.policy_keys FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.register_basis_elections(p_basis_code TEXT)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    INSERT INTO metadata_register.attribute_register (
        attribute_code, attribute_name, data_type, description, domain_code,
        is_multi_valued, is_required, default_precedence_rank, display_section, display_group,
        is_editable, is_visible, is_time_varying, time_dimension, metadata
    )
    SELECT accounting.measure_attribute(b.code, k.code),
           b.label || ' ' || k.label,
           'STRING',
           k.description || ' The ' || b.label || ' election for this record, set on the Accounting page; blank follows the book or the client.',
           'POSITION', FALSE, FALSE, 100, 'Accounting', 20 + k.display_order,
           FALSE, TRUE, TRUE, 'VALID_TIME',
           jsonb_build_object('accounting_policy', k.code, 'basis', b.code)
    FROM accounting.policy_keys k
    CROSS JOIN (
        SELECT DISTINCT ON (code) code, label FROM accounting.bases WHERE code = p_basis_code ORDER BY code, client_id NULLS FIRST
    ) b
    ON CONFLICT (attribute_code) DO UPDATE
    SET attribute_name = EXCLUDED.attribute_name,
        description = EXCLUDED.description,
        data_type = EXCLUDED.data_type,
        display_section = EXCLUDED.display_section,
        display_group = EXCLUDED.display_group,
        is_editable = FALSE,
        metadata = metadata_register.attribute_register.metadata || EXCLUDED.metadata;
    GET DIAGNOSTICS v_count = ROW_COUNT;

    INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
    SELECT t.id, a.id, FALSE, 100, a.display_group
    FROM metadata_register.attribute_register a
    JOIN metadata_register.domain_templates t ON t.template_code IN ('FUND_STANDARD', 'POSITION_STANDARD', 'SECURITY_STANDARD')
    WHERE a.metadata ->> 'basis' = p_basis_code AND a.metadata ? 'accounting_policy'
    ON CONFLICT (template_id, attribute_id) DO NOTHING;
    RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION accounting.register_basis_elections(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.register_new_basis_elections()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    PERFORM accounting.register_basis_elections(NEW.code);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION accounting.register_new_basis_elections() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_accounting_bases_register_elections ON accounting.bases;
CREATE TRIGGER trg_accounting_bases_register_elections
    AFTER INSERT ON accounting.bases
    FOR EACH ROW EXECUTE FUNCTION accounting.register_new_basis_elections();

-- As in 20261210110000, with a record's election written on the record.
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

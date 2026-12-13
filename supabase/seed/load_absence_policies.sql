-- What a record missing from a complete load means, per record type (docs/LOAD_ABSENCE.md).
-- Needs migration 20270220120000_load_absence. Safe to run again: each row is written
-- only when its type has none yet, so a policy someone changed is left as it is.
--
-- A policy does nothing on its own. A saved map must also say what its files are
-- complete for (Import maps, Completeness tab), for example "positions, for each fund
-- in the file". Until then every load runs as before.

-- Shared default for positions: a position an accounting system stops sending is no
-- longer held, so its amounts are zero from the file's As Of. Cost, realized gain,
-- dates and identifiers keep their history.
INSERT INTO entity_instances.load_absence_policies
    (client_id, domain_code, zero_attribute_codes, end_attribute_codes, end_link_codes, description)
SELECT NULL, 'POSITION',
       ARRAY['QUANTITY', 'FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE'],
       '{}', '{}',
       'A position left out of a complete holdings file is no longer held: quantity, funded par, unfunded commitment and market value are zero from the file''s As Of. Cost and realized gain keep their history.'
WHERE NOT EXISTS (
    SELECT 1 FROM entity_instances.load_absence_policies WHERE client_id IS NULL AND domain_code = 'POSITION'
);

-- Borrowing base collateral (supabase/seed/collateral_borrowing_base.sql). The collateral
-- types and their links to a facility belong to the sample client, so the policies do too.
-- A lease or receivable pool left off a facility's tape is released: its link to the
-- facility ends the day before the tape's As Of and its balance is zero. The record
-- stays, so it can be pledged elsewhere or come back.
DO $$
DECLARE
    v_client UUID;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    IF v_client IS NULL THEN
        RAISE NOTICE 'Sample client not found: collateral absence policies not written.';
        RETURN;
    END IF;
    INSERT INTO entity_instances.load_absence_policies
        (client_id, domain_code, zero_attribute_codes, end_attribute_codes, end_link_codes, description)
    SELECT v_client, 'COLLATERAL_EQUIPMENT_LEASE',
           ARRAY['EQL_DISCOUNTED_BALANCE'], '{}', ARRAY['EQUIPMENT_LEASE_DEAL'],
           'A lease left off a facility''s tape is released: its link to the facility ends and its discounted balance is zero from the tape''s As Of.'
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.load_absence_policies WHERE client_id = v_client AND domain_code = 'COLLATERAL_EQUIPMENT_LEASE'
    );
    INSERT INTO entity_instances.load_absence_policies
        (client_id, domain_code, zero_attribute_codes, end_attribute_codes, end_link_codes, description)
    SELECT v_client, 'COLLATERAL_RECEIVABLE_POOL',
           ARRAY['RCV_PRINCIPAL_BALANCE', 'RCV_LOAN_COUNT', 'RCV_SUBPRIME_BALANCE'], '{}', ARRAY['RECEIVABLE_POOL_DEAL'],
           'A receivable pool left off a facility''s tape is released: its link to the facility ends and its principal, loan count and subprime balance are zero from the tape''s As Of.'
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.load_absence_policies WHERE client_id = v_client AND domain_code = 'COLLATERAL_RECEIVABLE_POOL'
    );
END;
$$;

-- Capital structures for the borrowers of the BILL_MCMahON deals. Safe to run again.
--
-- One CAPITAL_STRUCTURE per statement period of each deal's borrower, linked to that
-- STATEMENT_PERIOD, with one CAPITAL_STACK_TRANCHE per tranche of the stack. Everything is
-- worked out from records already there, so no deal or borrower is named here:
--   * The funded debt adds up to the period's STATEMENT_DEBT, so the stack ties to the
--     balance sheet.
--   * Before the deal closes, the stack is the borrower's existing term loan. From the
--     close (the day the deal reached CLOSED, else its target close date) it is the deal's
--     own tranches, each linked to its security. Funded debt tranches are held at their size,
--     scaled down pro rata if the period's debt is smaller. Debt the deal's tranches do not
--     account for is a third-party tranche: pari passu when the deal holds a first lien tranche,
--     senior to it when the deal's debt is junior. Delayed draw and revolving tranches are
--     committed and undrawn.
--   * Enterprise value is LTM EBITDA (the trailing four quarters, annualised while fewer
--     are reported; a quarter missing a revenue or cost line is left out) times a multiple between 9.5x and 12.4x that is fixed for each borrower.
--     Common equity is what is left of it after the debt, preferred equity and warrants.
-- Ranking follows the security's instrument type: loans, delayed draw and revolving credit are
-- 1st lien (level 1), second lien loans level 2, mezzanine subordinated (level 3), preferred
-- equity level 4, and warrants rank with common equity (level 5).
-- Values hold from 2020-01-01 and are known from 2026-11-02, as the statement periods are.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_known timestamptz := TIMESTAMPTZ '2026-11-02 00:00:00+00';
    v_from date := DATE '2020-01-01';
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'CAPITAL_STACK_TRANCHE') THEN
        RAISE NOTICE 'Skipping the capital structure seed: client %, source %, or the entity types are missing', v_client, v_src;
        RETURN;
    END IF;

    -- ---------- current values of the records the seed reads ----------
    CREATE TEMP TABLE t_cur ON COMMIT DROP AS
    SELECT DISTINCT ON (eav.entity_id, ar.attribute_code)
           eav.entity_id, ar.attribute_code AS code, eav.golden_value AS val, eav.golden_value_numeric AS num, eav.valid_from
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
    JOIN entity_instances.master_entities me ON me.id = eav.entity_id AND me.client_id = v_client
    WHERE eav.valid_to = DATE '9999-12-31' AND eav.system_to > now()
      AND me.domain_code IN ('DEAL', 'DEAL_TRANCHE', 'SECURITY', 'STATEMENT_PERIOD')
    ORDER BY eav.entity_id, ar.attribute_code, eav.valid_from DESC, eav.system_from DESC;

    CREATE TEMP TABLE t_link ON COMMIT DROP AS
    SELECT r.parent_entity_id AS parent_id, r.child_entity_id AS child_id, r.relationship_code AS code
    FROM entity_instances.entity_relationships r
    JOIN entity_instances.master_entities p ON p.id = r.parent_entity_id AND p.client_id = v_client
    WHERE r.relationship_code IN ('DEAL_ISSUER', 'TRANCHE_DEAL', 'TRANCHE_SECURITY', 'STATEMENT_ISSUER')
      AND r.valid_to = DATE '9999-12-31' AND r.system_to > now();

    -- ---------- one deal per borrower ----------
    CREATE TEMP TABLE t_deal ON COMMIT DROP AS
    SELECT DISTINCT ON (l.child_id)
           l.child_id AS issuer_id, i.entity_name AS issuer_name, d.id AS deal_id, d.entity_name AS deal_name,
           COALESCE(
               (SELECT c.valid_from FROM t_cur c WHERE c.entity_id = d.id AND c.code = 'DEAL_STAGE' AND c.val = 'CLOSED'),
               (SELECT max(v.golden_value_date) FROM golden_master.entity_attribute_values v
                JOIN metadata_register.attribute_register ar ON ar.id = v.attribute_id AND ar.attribute_code = 'DEAL_TARGET_CLOSE_DATE'
                WHERE v.entity_id = d.id AND v.valid_to = DATE '9999-12-31' AND v.system_to > now())
           ) AS close_date,
           9.5 + (abs(hashtext(i.entity_code)) % 30) / 10.0 AS multiple
    FROM t_link l
    JOIN entity_instances.master_entities d ON d.id = l.parent_id AND d.is_active
    JOIN entity_instances.master_entities i ON i.id = l.child_id
    WHERE l.code = 'DEAL_ISSUER'
      AND EXISTS (SELECT 1 FROM t_link t WHERE t.code = 'TRANCHE_DEAL' AND t.child_id = d.id)
      AND EXISTS (SELECT 1 FROM t_link s WHERE s.code = 'STATEMENT_ISSUER' AND s.child_id = i.id)
    ORDER BY l.child_id, d.entity_code;

    -- ---------- the deal's tranches and their securities ----------
    CREATE TEMP TABLE t_tr ON COMMIT DROP AS
    SELECT d.deal_id, tr.id AS tranche_id, s.id AS security_id, s.entity_code AS security_code, s.entity_name AS security_name,
           COALESCE((SELECT c.val FROM t_cur c WHERE c.entity_id = s.id AND c.code = 'INSTRUMENT_TYPE'), 'LOAN') AS instrument,
           COALESCE((SELECT c.num FROM t_cur c WHERE c.entity_id = tr.id AND c.code = 'TRANCHE_SIZE'), 0) AS size,
           COALESCE((SELECT c.val FROM t_cur c WHERE c.entity_id = tr.id AND c.code = 'TRANCHE_IS_UNFUNDED'), 'false') = 'true' AS unfunded,
           (SELECT c.val FROM t_cur c WHERE c.entity_id = tr.id AND c.code = 'TRANCHE_PRICING') AS pricing
    FROM t_deal d
    JOIN t_link l ON l.code = 'TRANCHE_DEAL' AND l.child_id = d.deal_id
    JOIN entity_instances.master_entities tr ON tr.id = l.parent_id
    JOIN t_link ls ON ls.code = 'TRANCHE_SECURITY' AND ls.parent_id = tr.id
    JOIN entity_instances.master_entities s ON s.id = ls.child_id;

    ALTER TABLE t_tr ADD COLUMN lien text, ADD COLUMN priority int, ADD COLUMN is_equity boolean, ADD COLUMN funded_debt boolean;
    UPDATE t_tr SET
        lien = CASE instrument WHEN 'SECOND_LIEN_LOAN' THEN '2nd lien senior secured' WHEN 'MEZZANINE' THEN 'Subordinated'
                               WHEN 'PREFERRED_EQUITY' THEN 'Preferred equity' WHEN 'WARRANT' THEN 'Common equity' ELSE '1st lien senior secured' END,
        priority = CASE instrument WHEN 'SECOND_LIEN_LOAN' THEN 2 WHEN 'MEZZANINE' THEN 3 WHEN 'PREFERRED_EQUITY' THEN 4 WHEN 'WARRANT' THEN 5 ELSE 1 END,
        is_equity = instrument IN ('PREFERRED_EQUITY', 'WARRANT');
    UPDATE t_tr SET funded_debt = NOT is_equity AND NOT unfunded;

    -- ---------- each statement period, with its debt, cash and LTM EBITDA ----------
    CREATE TEMP TABLE t_per ON COMMIT DROP AS
    WITH q AS (
        SELECT d.issuer_id, sp.id AS statement_id, sp.entity_code AS statement_code,
               (SELECT c.val FROM t_cur c WHERE c.entity_id = sp.id AND c.code = 'STATEMENT_END')::date AS period_end,
               COALESCE((SELECT c.num FROM t_cur c WHERE c.entity_id = sp.id AND c.code = 'STATEMENT_DEBT'), 0) AS debt,
               -- A quarter missing any of the five lines has no EBITDA, so a blanked value does not skew the trailing average.
               (SELECT CASE WHEN count(c.num) = 5
                            THEN sum(CASE WHEN c.code = 'STATEMENT_REVENUE' THEN c.num ELSE -c.num END) END
                FROM t_cur c
                WHERE c.entity_id = sp.id AND c.code IN ('STATEMENT_REVENUE', 'STATEMENT_COGS', 'STATEMENT_SM', 'STATEMENT_RD', 'STATEMENT_GA')) AS ebitda
        FROM t_deal d
        JOIN t_link l ON l.code = 'STATEMENT_ISSUER' AND l.child_id = d.issuer_id
        JOIN entity_instances.master_entities sp ON sp.id = l.parent_id AND sp.is_active
    )
    SELECT q.*,
           avg(q.ebitda) OVER w * 4 AS ltm_ebitda
    FROM q
    WHERE q.period_end IS NOT NULL
    WINDOW w AS (PARTITION BY q.issuer_id ORDER BY q.period_end ROWS BETWEEN 3 PRECEDING AND CURRENT ROW);

    ALTER TABLE t_per ADD COLUMN ev numeric, ADD COLUMN multiple numeric, ADD COLUMN closed boolean, ADD COLUMN deal_id uuid, ADD COLUMN structure_code text, ADD COLUMN structure_name text;
    UPDATE t_per p SET
        multiple = d.multiple,
        ev = CASE WHEN p.ltm_ebitda > 0 THEN round(p.ltm_ebitda * d.multiple / 100000) * 100000 END,
        closed = d.close_date IS NOT NULL AND p.period_end >= d.close_date,
        deal_id = d.deal_id,
        structure_code = 'CAPSTRUCT-' || p.statement_code,
        structure_name = d.issuer_name || ' capital structure, ' || to_char(p.period_end, 'FMMon FMDD, YYYY')
    FROM t_deal d WHERE d.issuer_id = p.issuer_id;

    -- ---------- the tranches of each stack ----------
    CREATE TEMP TABLE t_layer (
        structure_code text, layer_code text, layer_name text, security_id uuid,
        priority int, lien text, is_equity boolean, holder text, commitment numeric, outstanding numeric, coupon text) ON COMMIT DROP;

    -- Before close: the existing term loan.
    INSERT INTO t_layer
    SELECT p.structure_code, p.structure_code || '-EXISTING', 'Existing senior term loan', NULL,
           1, '1st lien senior secured', FALSE, 'Existing lenders', round(p.debt), round(p.debt), 'SOFR + 6.25%'
    FROM t_per p WHERE NOT p.closed;

    -- After close: the deal's funded debt, at its size or scaled to the period's debt.
    INSERT INTO t_layer
    SELECT p.structure_code, p.structure_code || '-' || regexp_replace(t.security_code, '^.*-', ''), t.security_name, t.security_id,
           t.priority, t.lien, FALSE, 'Lenders in ' || d.deal_name, round(t.size),
           round(CASE WHEN f.total > p.debt AND f.total > 0 THEN t.size * p.debt / f.total ELSE t.size END), t.pricing
    FROM t_per p
    JOIN t_deal d ON d.issuer_id = p.issuer_id
    JOIN t_tr t ON t.deal_id = d.deal_id AND t.funded_debt
    JOIN (SELECT deal_id, sum(size) AS total, min(priority) AS top FROM t_tr WHERE funded_debt GROUP BY deal_id) f ON f.deal_id = d.deal_id
    WHERE p.closed;

    -- After close: committed, undrawn tranches.
    INSERT INTO t_layer
    SELECT p.structure_code, p.structure_code || '-' || regexp_replace(t.security_code, '^.*-', ''), t.security_name, t.security_id,
           t.priority, t.lien, FALSE, 'Lenders in ' || d.deal_name, round(t.size), 0, t.pricing
    FROM t_per p
    JOIN t_deal d ON d.issuer_id = p.issuer_id
    JOIN t_tr t ON t.deal_id = d.deal_id AND NOT t.is_equity AND t.unfunded
    WHERE p.closed;

    -- After close: debt the deal's tranches do not account for.
    INSERT INTO t_layer
    SELECT p.structure_code, p.structure_code || '-OTHER',
           CASE WHEN COALESCE(f.top, 1) = 1 THEN 'Other senior secured debt' ELSE 'Senior term loan' END, NULL,
           1, '1st lien senior secured', FALSE, 'Third-party lenders',
           round(p.debt - COALESCE(f.total, 0)), round(p.debt - COALESCE(f.total, 0)), 'SOFR + 5.75%'
    FROM t_per p
    JOIN t_deal d ON d.issuer_id = p.issuer_id
    LEFT JOIN (SELECT deal_id, sum(size) AS total, min(priority) AS top FROM t_tr WHERE funded_debt GROUP BY deal_id) f ON f.deal_id = d.deal_id
    WHERE p.closed AND p.debt - COALESCE(f.total, 0) >= 1000000;

    -- After close: preferred equity and warrants, at their size.
    INSERT INTO t_layer
    SELECT p.structure_code, p.structure_code || '-' || regexp_replace(t.security_code, '^.*-', ''), t.security_name, t.security_id,
           t.priority, t.lien, TRUE, 'Investors in ' || d.deal_name, round(t.size), round(t.size), t.pricing
    FROM t_per p
    JOIN t_deal d ON d.issuer_id = p.issuer_id
    JOIN t_tr t ON t.deal_id = d.deal_id AND t.is_equity
    WHERE p.closed;

    -- Common equity: what is left of the enterprise value.
    INSERT INTO t_layer
    SELECT p.structure_code, p.structure_code || '-COMMON', 'Sponsor common equity', NULL,
           5, 'Common equity', TRUE, 'Sponsor', v.amount, v.amount, NULL
    FROM t_per p
    CROSS JOIN LATERAL (
        SELECT round(greatest(COALESCE(p.ev, 0) - p.debt
            - COALESCE((SELECT sum(x.outstanding) FROM t_layer x WHERE x.structure_code = p.structure_code AND x.is_equity), 0), 0)) AS amount
    ) v
    WHERE p.ev IS NOT NULL;

    -- ---------- records ----------
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT p.structure_code, 'CAPITAL_STRUCTURE', dt.id, p.structure_name,
           'Every tranche of debt and equity at the end of the statement period, and the enterprise value it is measured against.',
           v_client, TRUE, '{"capStructureSample": true}'::jsonb
    FROM t_per p LEFT JOIN metadata_register.domain_templates dt ON dt.template_code = 'CAPITAL_STRUCTURE_STANDARD'
    ON CONFLICT (client_id, entity_code) DO UPDATE SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description,
        template_id = COALESCE(EXCLUDED.template_id, master_entities.template_id), is_active = TRUE, updated_at = now();

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT l.layer_code, 'CAPITAL_STACK_TRANCHE', dt.id, l.layer_name || ', ' || to_char(p.period_end, 'FMMon FMDD, YYYY'),
           l.layer_name || ' in ' || p.structure_name || '.', v_client, TRUE, '{"capStructureSample": true}'::jsonb
    FROM t_layer l JOIN t_per p ON p.structure_code = l.structure_code
    LEFT JOIN metadata_register.domain_templates dt ON dt.template_code = 'CAPITAL_STACK_TRANCHE_STANDARD'
    ON CONFLICT (client_id, entity_code) DO UPDATE SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description,
        template_id = COALESCE(EXCLUDED.template_id, master_entities.template_id), is_active = TRUE, updated_at = now();

    -- A tranche this seed wrote before and no longer writes (the deal closed earlier, say) is retired.
    UPDATE entity_instances.master_entities me SET is_active = FALSE, updated_at = now()
    WHERE me.client_id = v_client AND me.domain_code = 'CAPITAL_STACK_TRANCHE' AND me.metadata ->> 'capStructureSample' = 'true'
      AND me.is_active AND NOT EXISTS (SELECT 1 FROM t_layer l WHERE l.layer_code = me.entity_code);

    -- ---------- values ----------
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text) ON COMMIT DROP;
    INSERT INTO t_val
    SELECT structure_code, 'CAPSTRUCT_ENTERPRISE_VALUE', ev::text FROM t_per WHERE ev IS NOT NULL
    UNION ALL SELECT structure_code, 'CAPSTRUCT_VALUATION_BASIS',
        CASE WHEN ev IS NULL THEN 'No valuation: EBITDA is not positive'
             ELSE to_char(multiple, 'FM990.0') || 'x LTM EBITDA' END FROM t_per
    UNION ALL SELECT layer_code, 'CAPSTACK_PRIORITY', priority::text FROM t_layer
    UNION ALL SELECT layer_code, 'CAPSTACK_LIEN', lien FROM t_layer
    UNION ALL SELECT layer_code, 'CAPSTACK_IS_EQUITY', is_equity::text FROM t_layer
    UNION ALL SELECT layer_code, 'CAPSTACK_HOLDER', holder FROM t_layer
    UNION ALL SELECT layer_code, 'CAPSTACK_COMMITMENT', commitment::text FROM t_layer
    UNION ALL SELECT layer_code, 'CAPSTACK_OUTSTANDING', outstanding::text FROM t_layer
    UNION ALL SELECT layer_code, 'CAPSTACK_COUPON', coupon FROM t_layer WHERE coupon IS NOT NULL;

    -- Rerunning replaces what this seed wrote, and nothing else.
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND me.domain_code IN ('CAPITAL_STRUCTURE', 'CAPITAL_STACK_TRANCHE') AND me.metadata ->> 'capStructureSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           NULL,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v_from, DATE '9999-12-31', 100, '{"capStructureSample": true}'::jsonb, v_known
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    -- ---------- links ----------
    CREATE TEMP TABLE t_rel (parent_id uuid, child_id uuid, rel_code text) ON COMMIT DROP;
    INSERT INTO t_rel
    SELECT me.id, p.statement_id, 'CAPSTRUCT_STATEMENT'
    FROM t_per p JOIN entity_instances.master_entities me ON me.entity_code = p.structure_code AND me.client_id = v_client
    UNION ALL
    SELECT lm.id, sm.id, 'CAPSTACK_TRANCHE_STRUCTURE'
    FROM t_layer l
    JOIN entity_instances.master_entities lm ON lm.entity_code = l.layer_code AND lm.client_id = v_client
    JOIN entity_instances.master_entities sm ON sm.entity_code = l.structure_code AND sm.client_id = v_client
    UNION ALL
    SELECT lm.id, l.security_id, 'CAPSTACK_TRANCHE_SECURITY'
    FROM t_layer l
    JOIN entity_instances.master_entities lm ON lm.entity_code = l.layer_code AND lm.client_id = v_client
    WHERE l.security_id IS NOT NULL;

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, metadata, system_from)
    SELECT t.parent_id, t.child_id, rt.relationship_name, t.rel_code, TRUE, v_from, DATE '9999-12-31', '{"capStructureSample": true}'::jsonb, v_known
    FROM t_rel t
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = t.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships r
        WHERE r.parent_entity_id = t.parent_id AND r.child_entity_id = t.child_id AND r.relationship_code = t.rel_code
    );

    RAISE NOTICE 'Capital structures: % periods, % tranches', (SELECT count(*) FROM t_per), (SELECT count(*) FROM t_layer);
END $$;

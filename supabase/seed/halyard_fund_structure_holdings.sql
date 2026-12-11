-- The Halyard Senior Credit Fund II structure for the Accounting Fund tab.
-- Safe to run again. Needs 20270110150000 (accounting.holdings).
--
-- Two feeders invest in the fund, the fund owns its financing SPV outright and
-- 80% of a blocker (co-investors hold the other 20%), and the blocker owns 45%
-- of an aviation co-invest SPV. Every entity gets books here (CASH and GAAP,
-- shadow, from the fund's own start), so each appears in the Accounting tree,
-- Fund > Structure, Close order and Consolidated. Holdings start on the fund's
-- coverage start. Entity codes start with HSCF2-; the existing Funding I LLC
-- (HSCF2-SPV) is reused.

DO $$
DECLARE
    v_client uuid;
    v_fund uuid;
    v_start date;
BEGIN
    SELECT id, client_id INTO v_fund, v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND';
    IF v_fund IS NULL THEN
        RAISE NOTICE 'Skipping the Halyard structure seed: no HSCF2-FUND';
        RETURN;
    END IF;
    SELECT COALESCE(MIN(starts_on), DATE '2026-01-01') INTO v_start
    FROM accounting.coverage WHERE book_id = v_fund AND position_id IS NULL;

    -- The vehicles, as fund records.
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT e.code, 'FUND', t.id, e.name, e.description, v_client, '{"fundStructureHoldingsSample":true}'::jsonb
    FROM (VALUES
        ('HSCF2-FEEDER-OFF', 'Halyard SCF II Offshore Feeder Ltd.', 'Cayman feeder for non-US and tax-exempt investors; invests all its capital in Halyard Senior Credit Fund II.'),
        ('HSCF2-FEEDER-ON', 'Halyard SCF II Onshore Feeder LP', 'Delaware feeder for US taxable investors; invests all its capital in Halyard Senior Credit Fund II.'),
        ('HSCF2-BLOCKER', 'Halyard SCF II Blocker Corp.', 'Corporate blocker holding the fund''s equity co-investments; 80% owned by the fund, 20% by co-investors.'),
        ('HSCF2-AVIATION-SPV', 'Halyard Aviation Co-Invest SPV LLC', 'Aircraft lease co-investment vehicle; the blocker owns 45%, other sponsors the rest.')
    ) AS e(code, name, description)
    JOIN metadata_register.domain_templates t ON t.template_code = 'FUND_STANDARD'
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = e.code AND x.client_id = v_client);

    -- Books for each vehicle, the way the fund's own are kept.
    INSERT INTO accounting.coverage (client_id, book_id, basis_code, mode, starts_on, note)
    SELECT v_client, me.id, b.basis, 'SHADOW', v_start, 'Halyard structure sample'
    FROM entity_instances.master_entities me
    CROSS JOIN (VALUES ('CASH'), ('GAAP')) AS b(basis)
    WHERE me.client_id = v_client AND me.entity_code IN ('HSCF2-FEEDER-OFF', 'HSCF2-FEEDER-ON', 'HSCF2-BLOCKER', 'HSCF2-AVIATION-SPV', 'HSCF2-SPV')
      AND NOT EXISTS (SELECT 1 FROM accounting.coverage c WHERE c.book_id = me.id AND c.basis_code = b.basis AND c.position_id IS NULL);

    -- Who holds what.
    INSERT INTO accounting.holdings (client_id, holder_book_id, investee_book_id, method, share, starts_on, note)
    SELECT v_client, holder.id, investee.id, h.method, h.share, v_start, h.note
    FROM (VALUES
        ('HSCF2-FEEDER-OFF', 'HSCF2-FUND', 'FAIR_VALUE', 0.38, 'Feeder carries its interest in the master at its share of net assets.'),
        ('HSCF2-FEEDER-ON', 'HSCF2-FUND', 'FAIR_VALUE', 0.62, 'Feeder carries its interest in the master at its share of net assets.'),
        ('HSCF2-FUND', 'HSCF2-SPV', 'PASS_THROUGH', 1.00, 'Financing SPV owned outright; its lines are the fund''s.'),
        ('HSCF2-FUND', 'HSCF2-BLOCKER', 'EQUITY_PICKUP', 0.80, 'Co-investors hold the other 20%.'),
        ('HSCF2-BLOCKER', 'HSCF2-AVIATION-SPV', 'EQUITY_PICKUP', 0.45, 'Significant influence, not control.')
    ) AS h(holder_code, investee_code, method, share, note)
    JOIN entity_instances.master_entities holder ON holder.entity_code = h.holder_code AND holder.client_id = v_client
    JOIN entity_instances.master_entities investee ON investee.entity_code = h.investee_code AND investee.client_id = v_client
    WHERE NOT EXISTS (
        SELECT 1 FROM accounting.holdings x WHERE x.holder_book_id = holder.id AND x.investee_book_id = investee.id
    );
END $$;

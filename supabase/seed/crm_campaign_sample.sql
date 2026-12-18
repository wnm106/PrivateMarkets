-- Fundraising campaign sample: two raises in the CRM with the investors targeted in each, the
-- target (Our Ask) set for each, how Northgate Teachers' Retirement moved through the stages of
-- one of them, and a year of activity with Northgate tagged to each campaign, so the investor
-- surface's Campaigns tab (and the CRM's Fundraising tabs) have a timeline to show.
-- Safe to run again. It lands in the client that holds HSCF2-FUND, on the companies the CRM
-- sample made for the HSCF2 investors (CO-HSCF2-INV-<name>), and skips those it cannot find.
--
-- Campaigns   FR-HSCF3      Halyard Senior Credit Fund III: target $750M, hard cap $900M,
--                           first close 2027-03-31, open. No fund record yet.
--             FR-MDLON-2    Halyard Middle Market Direct Lending, second close: target $300M,
--                           first close held 2026-09-30, raising for HALY-FUND-MDL-ON.
-- Investors   Seven HSCF2 investors in Fund III and three in the second close, each at a stage
--             with its target and amount. Northgate's place in Fund III carries its history:
--             prospect, contacted, meeting, DDQ, soft circle, and its target raised from $50M to $60M.
-- People      Two people at Northgate, so its activity has names.
-- Activity    Emails, calls, meetings, notes and an open task with Northgate tagged to each
--             campaign, two touches with it tagged to neither, and one Fund III email with
--             Eastbrook (on Eastbrook's timeline, not Northgate's). Each is known from when it happened.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_tpl_raise uuid;
    v_tpl_place uuid;
    v_tpl_contact uuid;
    v_tpl_aff uuid;
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND';
    SELECT id INTO v_src FROM entity_instances.source_registry
    WHERE source_code IN ('INTERNAL', 'MANUAL') ORDER BY CASE source_code WHEN 'MANUAL' THEN 0 ELSE 1 END LIMIT 1;
    SELECT id INTO v_tpl_raise FROM metadata_register.domain_templates WHERE template_code = 'FUNDRAISE_STANDARD';
    SELECT id INTO v_tpl_place FROM metadata_register.domain_templates WHERE template_code = 'RAISE_INVESTOR_STANDARD';
    SELECT id INTO v_tpl_contact FROM metadata_register.domain_templates WHERE template_code = 'CONTACT_STANDARD';
    SELECT id INTO v_tpl_aff FROM metadata_register.domain_templates WHERE template_code = 'CONTACT_AFFILIATION_STANDARD';
    IF v_client IS NULL OR v_src IS NULL OR v_tpl_raise IS NULL OR v_tpl_place IS NULL THEN
        RAISE NOTICE 'Skipping the campaign sample: client % source % templates % %', v_client, v_src, v_tpl_raise, v_tpl_place;
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'CO-HSCF2-INV-northgate') THEN
        RAISE NOTICE 'Skipping the campaign sample: the HSCF2 investors have no CRM companies (run crm_sample.sql first)';
        RETURN;
    END IF;

    -- ---------- the campaigns and who is targeted in each ----------
    CREATE TEMP TABLE t_place (code text, raise_code text, firm text, stage text, ask numeric, amount numeric, note text) ON COMMIT DROP;
    INSERT INTO t_place VALUES
        ('RI-HSCF3-northgate', 'FR-HSCF3', 'northgate', 'SOFT_CIRCLE', 60000000, 50000000, 'Existing HSCF2 founder LP; wants the founder fee break again.'),
        ('RI-HSCF3-eastbrook', 'FR-HSCF3', 'eastbrook', 'COMMITTED', 75000000, 75000000, 'Existing HSCF2 founder LP.'),
        ('RI-HSCF3-crestline', 'FR-HSCF3', 'crestline', 'DDQ', 40000000, 0, NULL),
        ('RI-HSCF3-lakeshore', 'FR-HSCF3', 'lakeshore', 'CONTACTED', 40000000, 0, NULL),
        ('RI-HSCF3-ashford', 'FR-HSCF3', 'ashford', 'SOFT_CIRCLE', 35000000, 35000000, NULL),
        ('RI-HSCF3-pinnacle', 'FR-HSCF3', 'pinnacle', 'PROSPECT', 30000000, 0, NULL),
        ('RI-HSCF3-oakhaven', 'FR-HSCF3', 'oakhaven', 'MEETING', 25000000, 0, NULL),
        ('RI-MDLON2-northgate', 'FR-MDLON-2', 'northgate', 'CLOSED', 25000000, 25000000, 'Came in at the second close.'),
        ('RI-MDLON2-marlow', 'FR-MDLON-2', 'marlow', 'SOFT_CIRCLE', 10000000, 10000000, NULL),
        ('RI-MDLON2-calder', 'FR-MDLON-2', 'calder', 'DDQ', 8000000, 0, NULL);
    DELETE FROM t_place p WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities c WHERE c.client_id = v_client AND c.entity_code = 'CO-HSCF2-INV-' || p.firm);

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    VALUES
        ('FR-HSCF3', 'FUNDRAISE', v_tpl_raise, 'Halyard Senior Credit Fund III', 'Sample fundraising campaign for the CRM and the investor surface.', v_client, '{"campaignSample":true}'::jsonb),
        ('FR-MDLON-2', 'FUNDRAISE', v_tpl_raise, 'Halyard Middle Market Direct Lending, second close', 'Sample fundraising campaign for the CRM and the investor surface.', v_client, '{"campaignSample":true}'::jsonb)
    ON CONFLICT (client_id, entity_code) DO UPDATE
    SET entity_name = EXCLUDED.entity_name, template_id = EXCLUDED.template_id, is_active = TRUE, metadata = EXCLUDED.metadata;

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT p.code, 'RAISE_INVESTOR', v_tpl_place, c.entity_name || ' in ' || r.entity_name, 'Sample place in a fundraising campaign.', v_client, '{"campaignSample":true}'::jsonb
    FROM t_place p
    JOIN entity_instances.master_entities c ON c.client_id = v_client AND c.entity_code = 'CO-HSCF2-INV-' || p.firm
    JOIN entity_instances.master_entities r ON r.client_id = v_client AND r.entity_code = p.raise_code
    ON CONFLICT (client_id, entity_code) DO UPDATE
    SET entity_name = EXCLUDED.entity_name, template_id = EXCLUDED.template_id, is_active = TRUE, metadata = EXCLUDED.metadata;

    -- Two people at Northgate.
    IF v_tpl_contact IS NOT NULL AND v_tpl_aff IS NOT NULL THEN
        INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
        VALUES
            ('CT-CAMP-northgate-1', 'CONTACT', v_tpl_contact, 'Priya Raman', 'Sample contact for the campaign sample.', v_client, '{"campaignSample":true}'::jsonb),
            ('CT-CAMP-northgate-2', 'CONTACT', v_tpl_contact, 'Tom Ellis', 'Sample contact for the campaign sample.', v_client, '{"campaignSample":true}'::jsonb),
            ('AF-CAMP-northgate-1', 'CONTACT_AFFILIATION', v_tpl_aff, 'Priya Raman at Northgate Teachers'' Retirement', NULL, v_client, '{"campaignSample":true}'::jsonb),
            ('AF-CAMP-northgate-2', 'CONTACT_AFFILIATION', v_tpl_aff, 'Tom Ellis at Northgate Teachers'' Retirement', NULL, v_client, '{"campaignSample":true}'::jsonb)
        ON CONFLICT (client_id, entity_code) DO UPDATE
        SET entity_name = EXCLUDED.entity_name, template_id = EXCLUDED.template_id, is_active = TRUE, metadata = EXCLUDED.metadata;
    END IF;

    -- ---------- values, with Northgate's place in Fund III changing over time ----------
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, valid_from date, valid_to date DEFAULT DATE '9999-12-31', reason text) ON COMMIT DROP;
    INSERT INTO t_val (entity_code, attribute_code, val, valid_from) VALUES
        ('FR-HSCF3', 'RAISE_TARGET', '750000000', DATE '2026-07-01'),
        ('FR-HSCF3', 'RAISE_HARD_CAP', '900000000', DATE '2026-07-01'),
        ('FR-HSCF3', 'RAISE_FIRST_CLOSE', '2027-03-31', DATE '2026-07-01'),
        ('FR-HSCF3', 'RAISE_STATUS', 'OPEN', DATE '2026-07-01'),
        ('FR-HSCF3', 'RAISE_OWNER', 'Bill McMahon', DATE '2026-07-01'),
        ('FR-MDLON-2', 'RAISE_TARGET', '300000000', DATE '2026-03-01'),
        ('FR-MDLON-2', 'RAISE_HARD_CAP', '350000000', DATE '2026-03-01'),
        ('FR-MDLON-2', 'RAISE_FIRST_CLOSE', '2026-09-30', DATE '2026-03-01'),
        ('FR-MDLON-2', 'RAISE_STATUS', 'OPEN', DATE '2026-03-01'),
        ('FR-MDLON-2', 'RAISE_OWNER', 'Dana Ruiz', DATE '2026-03-01');
    UPDATE t_val SET valid_to = DATE '2026-09-29' WHERE entity_code = 'FR-MDLON-2' AND attribute_code = 'RAISE_STATUS';
    INSERT INTO t_val (entity_code, attribute_code, val, valid_from) VALUES ('FR-MDLON-2', 'RAISE_STATUS', 'FIRST_CLOSE_HELD', DATE '2026-09-30');

    -- Every place but Northgate's in Fund III: its values from the day it joined.
    INSERT INTO t_val (entity_code, attribute_code, val, valid_from)
    SELECT p.code, a.attr, a.val, CASE p.raise_code WHEN 'FR-HSCF3' THEN DATE '2026-08-03' ELSE DATE '2026-03-16' END
    FROM t_place p
    CROSS JOIN LATERAL (VALUES ('RAISE_INV_STAGE', p.stage), ('RAISE_INV_ASK', p.ask::text), ('RAISE_INV_AMOUNT', p.amount::text), ('RAISE_INV_NOTE', p.note)) AS a(attr, val)
    WHERE p.code <> 'RI-HSCF3-northgate' AND a.val IS NOT NULL;

    -- Northgate in Fund III: each stage it moved through, and the target raised after the DDQ.
    INSERT INTO t_val (entity_code, attribute_code, val, valid_from, valid_to, reason) VALUES
        ('RI-HSCF3-northgate', 'RAISE_INV_STAGE', 'PROSPECT', DATE '2026-08-04', DATE '2026-08-19', 'Added to the raise in the CRM'),
        ('RI-HSCF3-northgate', 'RAISE_INV_STAGE', 'CONTACTED', DATE '2026-08-20', DATE '2026-09-14', 'Intro call held'),
        ('RI-HSCF3-northgate', 'RAISE_INV_STAGE', 'MEETING', DATE '2026-09-15', DATE '2026-10-21', 'Met the investment team on site'),
        ('RI-HSCF3-northgate', 'RAISE_INV_STAGE', 'DDQ', DATE '2026-10-22', DATE '2026-11-29', 'DDQ sent'),
        ('RI-HSCF3-northgate', 'RAISE_INV_STAGE', 'SOFT_CIRCLE', DATE '2026-11-30', DATE '9999-12-31', 'Soft circled $50M after their investment committee'),
        ('RI-HSCF3-northgate', 'RAISE_INV_ASK', '50000000', DATE '2026-08-04', DATE '2026-10-21', 'Added to the raise in the CRM'),
        ('RI-HSCF3-northgate', 'RAISE_INV_ASK', '60000000', DATE '2026-10-22', DATE '9999-12-31', 'Raised after they asked for a larger allocation'),
        ('RI-HSCF3-northgate', 'RAISE_INV_AMOUNT', '0', DATE '2026-08-04', DATE '2026-11-29', 'Added to the raise in the CRM'),
        ('RI-HSCF3-northgate', 'RAISE_INV_AMOUNT', '50000000', DATE '2026-11-30', DATE '9999-12-31', 'Soft circled $50M after their investment committee'),
        ('RI-HSCF3-northgate', 'RAISE_INV_NOTE', 'Existing HSCF2 founder LP; wants the founder fee break again.', DATE '2026-08-04', DATE '9999-12-31', NULL);

    INSERT INTO t_val (entity_code, attribute_code, val, valid_from) VALUES
        ('CT-CAMP-northgate-1', 'CONTACT_FIRST_NAME', 'Priya', DATE '2024-01-01'),
        ('CT-CAMP-northgate-1', 'CONTACT_LAST_NAME', 'Raman', DATE '2024-01-01'),
        ('CT-CAMP-northgate-1', 'CONTACT_EMAIL', 'praman@northgateteachers.example', DATE '2024-01-01'),
        ('CT-CAMP-northgate-1', 'CONTACT_STATUS', 'ACTIVE', DATE '2024-01-01'),
        ('CT-CAMP-northgate-2', 'CONTACT_FIRST_NAME', 'Tom', DATE '2024-01-01'),
        ('CT-CAMP-northgate-2', 'CONTACT_LAST_NAME', 'Ellis', DATE '2024-01-01'),
        ('CT-CAMP-northgate-2', 'CONTACT_EMAIL', 'tellis@northgateteachers.example', DATE '2024-01-01'),
        ('CT-CAMP-northgate-2', 'CONTACT_STATUS', 'ACTIVE', DATE '2024-01-01'),
        ('AF-CAMP-northgate-1', 'CRM_AFF_ROLE', 'INVESTMENT_OFFICER', DATE '2024-01-01'),
        ('AF-CAMP-northgate-1', 'CRM_AFF_TITLE', 'Chief Investment Officer', DATE '2024-01-01'),
        ('AF-CAMP-northgate-1', 'CRM_AFF_IS_PRIMARY', 'true', DATE '2024-01-01'),
        ('AF-CAMP-northgate-2', 'CRM_AFF_ROLE', 'ANALYST', DATE '2024-01-01'),
        ('AF-CAMP-northgate-2', 'CRM_AFF_TITLE', 'Director, Private Credit', DATE '2024-01-01'),
        ('AF-CAMP-northgate-2', 'CRM_AFF_IS_PRIMARY', 'false', DATE '2024-01-01');

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE eav.entity_id = me.id AND eav.attribute_id = ar.id
      AND me.client_id = v_client
      AND EXISTS (SELECT 1 FROM t_val v WHERE v.entity_code = me.entity_code AND v.attribute_code = ar.attribute_code);

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, precedence_rank, metadata, system_from, override_reason)
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           v.valid_from, v.valid_to, 100, '{"campaignSample":true}'::jsonb, v.valid_from::timestamptz, v.reason
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    -- ---------- links ----------
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text, valid_from date) ON COMMIT DROP;
    INSERT INTO t_rel SELECT p.code, p.raise_code, 'RAISE_INVESTOR_RAISE', CASE p.raise_code WHEN 'FR-HSCF3' THEN DATE '2026-08-03' ELSE DATE '2026-03-16' END FROM t_place p;
    INSERT INTO t_rel SELECT p.code, 'CO-HSCF2-INV-' || p.firm, 'RAISE_INVESTOR_COMPANY', CASE p.raise_code WHEN 'FR-HSCF3' THEN DATE '2026-08-03' ELSE DATE '2026-03-16' END FROM t_place p;
    INSERT INTO t_rel VALUES
        ('FR-MDLON-2', 'HALY-FUND-MDL-ON', 'FUNDRAISE_FUND', DATE '2026-03-01'),
        ('AF-CAMP-northgate-1', 'CO-HSCF2-INV-northgate', 'AFFILIATION_COMPANY', DATE '2018-01-01'),
        ('AF-CAMP-northgate-1', 'CT-CAMP-northgate-1', 'AFFILIATION_CONTACT', DATE '2018-01-01'),
        ('AF-CAMP-northgate-2', 'CO-HSCF2-INV-northgate', 'AFFILIATION_COMPANY', DATE '2018-01-01'),
        ('AF-CAMP-northgate-2', 'CT-CAMP-northgate-2', 'AFFILIATION_CONTACT', DATE '2018-01-01');
    -- A place in a raise was known from the day it joined (the first value above is the earlier of the two).
    UPDATE t_rel SET valid_from = DATE '2026-08-03' WHERE parent_code = 'RI-HSCF3-northgate';

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata, system_from)
    SELECT DISTINCT p.id, c.id, rt.relationship_name, r.rel_code, TRUE, r.valid_from, '{"campaignSample":true}'::jsonb, r.valid_from::timestamptz
    FROM t_rel r
    JOIN entity_instances.master_entities p ON p.entity_code = r.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = r.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = r.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = r.rel_code AND (x.system_to IS NULL OR x.system_to > NOW())
    );

    -- ---------- activity ----------
    DELETE FROM crm.interactions WHERE client_id = v_client AND external_id LIKE 'crm-campaign-%';

    -- tag: the campaign each is tagged to (NULL for none). firm: whose activity it is. people: which Northgate people are on it.
    CREATE TEMP TABLE t_act (k text, firm text, tag text, kind text, at timestamptz, subject text, body text, direction text, people int[], due date) ON COMMIT DROP;
    INSERT INTO t_act VALUES
        ('n1', 'northgate', 'FR-HSCF3', 'EMAIL', '2026-08-04 14:10+00', 'Halyard Senior Credit Fund III: early look', 'Sharing the early terms for Fund III ahead of the formal launch. As a founder LP in Fund II you would be first in line.', 'OUTBOUND', '{1}', NULL),
        ('n2', 'northgate', 'FR-HSCF3', 'CALL', '2026-08-20 16:00+00', 'Intro call on Fund III', 'They liked the senior secured focus and want to see the Fund II loss record by vintage.', NULL, '{1,2}', NULL),
        ('n3', 'northgate', 'FR-HSCF3', 'MEETING', '2026-09-15 15:00+00', 'On-site with the Northgate investment team', 'Walked through the pipeline and the Fund II portfolio. Asked for a larger allocation than Fund II and the founder fee break again.', NULL, '{1,2}', NULL),
        ('n4', 'northgate', 'FR-HSCF3', 'EMAIL', '2026-10-22 13:30+00', 'Fund III DDQ and data room access', 'DDQ and data room access attached. Target raised to $60M at their request.', 'OUTBOUND', '{2}', NULL),
        ('n5', 'northgate', 'FR-HSCF3', 'CALL', '2026-11-04 17:00+00', 'DDQ follow-up: concentration limits and leverage', 'Questions on single-name limits and the facility. Answered on the call; they will take it to their committee on 24 November.', NULL, '{2}', NULL),
        ('n6', 'northgate', 'FR-HSCF3', 'NOTE', '2026-11-25 20:00+00', 'Northgate committee approved Fund III', 'Priya called: the committee approved up to $50M, subject to the side letter.', NULL, '{1}', NULL),
        ('n7', 'northgate', 'FR-HSCF3', 'EMAIL', '2026-11-30 12:45+00', 'Re: Fund III soft circle', 'Confirming a soft circle of $50M for the first close, subject to the side letter.', 'INBOUND', '{1}', NULL),
        ('n8', 'northgate', 'FR-HSCF3', 'TASK', '2026-12-08 09:00+00', 'Send Northgate the side letter draft', NULL, NULL, '{1}', DATE '2026-12-20'),
        ('m1', 'northgate', 'FR-MDLON-2', 'EMAIL', '2026-04-02 14:00+00', 'Direct Lending second close', 'Inviting Northgate into the second close of the onshore direct lending fund.', 'OUTBOUND', '{1}', NULL),
        ('m2', 'northgate', 'FR-MDLON-2', 'MEETING', '2026-06-10 15:00+00', 'Direct Lending portfolio review', 'Reviewed the first-close portfolio; they will commit $25M.', NULL, '{1,2}', NULL),
        ('m3', 'northgate', 'FR-MDLON-2', 'EMAIL', '2026-09-30 18:00+00', 'Welcome to the second close', 'Your $25M commitment is accepted at the second close.', 'OUTBOUND', '{1}', NULL),
        ('u1', 'northgate', NULL, 'CALL', '2026-12-02 16:30+00', 'Quarterly call on HSCF2', 'Quarterly update on Fund II; no campaign discussed.', NULL, '{2}', NULL),
        ('u2', 'northgate', NULL, 'EMAIL', '2026-12-10 13:00+00', 'Q3 capital account statement', 'Their Q3 statement for Fund II.', 'OUTBOUND', '{2}', NULL),
        ('e1', 'eastbrook', 'FR-HSCF3', 'EMAIL', '2026-11-18 15:00+00', 'Fund III commitment confirmed', 'Eastbrook confirms $75M for the first close.', 'INBOUND', '{}', NULL);
    DELETE FROM t_act a WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities c WHERE c.client_id = v_client AND c.entity_code = 'CO-HSCF2-INV-' || a.firm);

    INSERT INTO crm.interactions (id, client_id, kind, subject, occurred_at, ends_at, direction, body_text, location, source, external_id, due_on, created_at, updated_at)
    SELECT gen_random_uuid(), v_client, a.kind, a.subject, a.at,
           CASE WHEN a.kind = 'MEETING' THEN a.at + INTERVAL '90 minutes' END,
           a.direction, a.body,
           CASE WHEN a.kind = 'MEETING' THEN 'Their office' END,
           CASE WHEN a.kind = 'EMAIL' THEN 'OUTLOOK' ELSE 'MANUAL' END,
           'crm-campaign-' || a.k, a.due, a.at, a.at
    FROM t_act a;

    INSERT INTO crm.interaction_parties (interaction_id, client_id, entity_id, address, display_name, party_role, is_internal)
    -- The company.
    SELECT i.id, v_client, co.id, NULL, co.entity_name, 'TAGGED', FALSE
    FROM t_act a
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-campaign-' || a.k
    JOIN entity_instances.master_entities co ON co.client_id = v_client AND co.entity_code = 'CO-HSCF2-INV-' || a.firm
    UNION ALL
    -- The campaign it is tagged to.
    SELECT i.id, v_client, r.id, NULL, r.entity_name, 'TAGGED', FALSE
    FROM t_act a
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-campaign-' || a.k
    JOIN entity_instances.master_entities r ON r.client_id = v_client AND r.entity_code = a.tag
    UNION ALL
    -- Northgate's people on it.
    SELECT i.id, v_client, ct.id,
           CASE n WHEN 1 THEN 'praman@northgateteachers.example' ELSE 'tellis@northgateteachers.example' END,
           ct.entity_name,
           CASE a.kind WHEN 'EMAIL' THEN (CASE a.direction WHEN 'INBOUND' THEN 'FROM' ELSE 'TO' END) WHEN 'MEETING' THEN 'ATTENDEE' ELSE 'TAGGED' END,
           FALSE
    FROM t_act a
    CROSS JOIN LATERAL unnest(a.people) AS n
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-campaign-' || a.k
    JOIN entity_instances.master_entities ct ON ct.client_id = v_client AND ct.entity_code = 'CT-CAMP-northgate-' || n
    UNION ALL
    -- Our side.
    SELECT i.id, v_client, NULL,
           CASE WHEN a.tag = 'FR-MDLON-2' THEN 'dana@meridian.example' ELSE 'bill@meridian.example' END,
           CASE WHEN a.tag = 'FR-MDLON-2' THEN 'Dana Ruiz' ELSE 'Bill McMahon' END,
           CASE WHEN a.kind = 'EMAIL' AND a.direction = 'INBOUND' THEN 'TO' WHEN a.kind = 'EMAIL' THEN 'FROM' ELSE 'ATTENDEE' END,
           TRUE
    FROM t_act a
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-campaign-' || a.k
    WHERE a.kind <> 'TASK';

    RAISE NOTICE 'Campaign sample: % places in 2 campaigns, % interactions', (SELECT count(*) FROM t_place), (SELECT count(*) FROM t_act);
END $$;

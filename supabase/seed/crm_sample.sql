-- CRM sample: one Company per firm the client already deals with, the people at
-- the most active of them, and a year of emails, meetings, calls and notes with
-- them, so the CRM surface (/s/crm) has coverage, staleness and KPIs to show.
-- Safe to run again. It lands in the client that holds HSCF2-FUND.
--
-- Companies   One per sponsor, investor, lender, and borrower of a deal. Records
--             whose names are the same firm (punctuation and a legal suffix such
--             as LLC or LP aside) share one company. Each role record points at
--             its company (SPONSOR_COMPANY, INVESTOR_COMPANY, ISSUER_COMPANY...),
--             which is where the company's roles come from. Plus three firms with
--             no role record: an adviser, a law firm and a prospect.
-- People      Three people at each of the eighteen most active companies, with
--             their role and title, one of them the main contact.
-- Activity    Emails, meetings, calls and notes from 400 days before 2026-12-15 to
--             then. A few companies are left with nothing recent, so they show as
--             stale. Every row is known from when it happened.
-- Staged      Four addresses seen on emails that match no contact.
--
-- Every sample address is at an .example domain. The client's own domain is
-- meridian.example.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_tpl_company uuid;
    v_tpl_contact uuid;
    v_tpl_aff uuid;
    v_end date := DATE '2026-12-15';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND';
    SELECT id INTO v_src FROM entity_instances.source_registry
    WHERE source_code IN ('INTERNAL', 'MANUAL') ORDER BY CASE source_code WHEN 'INTERNAL' THEN 0 ELSE 1 END LIMIT 1;
    SELECT id INTO v_tpl_company FROM metadata_register.domain_templates WHERE template_code = 'COMPANY_STANDARD';
    SELECT id INTO v_tpl_contact FROM metadata_register.domain_templates WHERE template_code = 'CONTACT_STANDARD';
    SELECT id INTO v_tpl_aff FROM metadata_register.domain_templates WHERE template_code = 'CONTACT_AFFILIATION_STANDARD';
    IF v_client IS NULL OR v_src IS NULL OR v_tpl_company IS NULL THEN
        RAISE NOTICE 'Skipping the CRM sample: client % source % template %', v_client, v_src, v_tpl_company;
        RETURN;
    END IF;

    INSERT INTO crm.internal_domains (client_id, domain) VALUES (v_client, 'meridian.example') ON CONFLICT DO NOTHING;

    -- ---------- the role records and the firm each is ----------
    CREATE TEMP TABLE t_role ON COMMIT DROP AS
    SELECT me.id, me.entity_code, me.entity_name, me.domain_code,
           CASE me.domain_code WHEN 'ISSUER' THEN 'ISSUER_COMPANY' WHEN 'SPONSOR' THEN 'SPONSOR_COMPANY' WHEN 'INVESTOR' THEN 'INVESTOR_COMPANY'
                               WHEN 'LENDER' THEN 'LENDER_COMPANY' END AS rel_code,
           btrim(regexp_replace(regexp_replace(lower(me.entity_name), '[^a-z0-9 ]+', ' ', 'g'),
                 '\s+(llc|lp|l p|inc|ltd|limited|plc|corp|corporation|co|company|holdings|group|sarl|gmbh|n a)\s*$', '')) AS firm_key
    FROM entity_instances.master_entities me
    WHERE me.client_id = v_client AND me.is_active
      -- Placeholder sponsor records name a kind of owner, not a firm.
      AND me.entity_name !~* '^(founder owned|court supervised|none|n/?a|unknown)$'
      AND (me.domain_code IN ('SPONSOR', 'INVESTOR', 'LENDER')
           OR (me.domain_code = 'ISSUER' AND EXISTS (
               SELECT 1 FROM entity_instances.entity_relationships r
               WHERE r.child_entity_id = me.id AND r.relationship_code = 'DEAL_ISSUER' AND (r.system_to IS NULL OR r.system_to > NOW()))));
    UPDATE t_role SET firm_key = regexp_replace(firm_key, '\s+', ' ', 'g');

    CREATE TEMP TABLE t_firm ON COMMIT DROP AS
    SELECT firm_key,
           'CO-' || min(entity_code) AS code,
           (array_agg(entity_name ORDER BY CASE domain_code WHEN 'SPONSOR' THEN 0 WHEN 'INVESTOR' THEN 1 WHEN 'LENDER' THEN 2 ELSE 3 END, entity_name))[1] AS name,
           (array_agg(domain_code ORDER BY CASE domain_code WHEN 'SPONSOR' THEN 0 WHEN 'INVESTOR' THEN 1 WHEN 'LENDER' THEN 2 ELSE 3 END))[1] AS lead_role,
           row_number() OVER (ORDER BY min(entity_code)) AS n
    FROM t_role GROUP BY firm_key;

    INSERT INTO t_firm (firm_key, code, name, lead_role, n) VALUES
        ('harbourline advisory', 'CO-HARBOURLINE', 'Harbourline Advisory Partners', 'ADVISER', 1001),
        ('castellan whitfield', 'CO-CASTELLAN', 'Castellan & Whitfield LLP', 'LAW_FIRM', 1002),
        ('northgate family office', 'CO-NORTHGATE', 'Northgate Family Office', 'PROSPECT', 1003);

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT f.code, 'COMPANY', v_tpl_company, f.name, 'Sample company for the CRM.', v_client, '{"crmSample":true}'::jsonb
    FROM t_firm f
    ON CONFLICT (client_id, entity_code) DO UPDATE
    SET entity_name = EXCLUDED.entity_name, template_id = EXCLUDED.template_id, domain_code = EXCLUDED.domain_code,
        is_active = TRUE, metadata = EXCLUDED.metadata;

    -- ---------- people ----------
    -- The eighteen companies with the most people: sponsors and investors first, then lenders and borrowers.
    -- Taken in turn from each role, so sponsors, investors, lenders and borrowers all have people.
    CREATE TEMP TABLE t_covered ON COMMIT DROP AS
    SELECT x.firm_key, x.code, x.name, x.lead_role, x.n,
           row_number() OVER (ORDER BY x.turn, CASE x.lead_role WHEN 'SPONSOR' THEN 0 WHEN 'INVESTOR' THEN 1 WHEN 'ISSUER' THEN 2 WHEN 'LENDER' THEN 3 ELSE 4 END) AS rank
    FROM (SELECT f.*, row_number() OVER (PARTITION BY f.lead_role ORDER BY f.n) AS turn FROM t_firm f) x;
    DELETE FROM t_covered WHERE rank > 18 AND lead_role NOT IN ('ADVISER', 'LAW_FIRM', 'PROSPECT');

    CREATE TEMP TABLE t_person ON COMMIT DROP AS
    SELECT c.code AS company_code, c.name AS company_name, c.rank, c.lead_role, k AS slot,
           'CT-' || substr(c.code, 4) || '-' || k AS code,
           (ARRAY['Avery','Jordan','Morgan','Priya','Daniel','Elena','Marcus','Sofia','Hiro','Grace','Tomas','Nadia','Owen','Leah','Rafael','Chloe','Victor','Imani','Lucas','Mei'])[1 + ((c.rank * 7 + k * 3) % 20)] AS first_name,
           (ARRAY['Calloway','Whitmore','Ashford','Reyes','Lindqvist','Okafor','Brennan','Castillo','Tanaka','Holloway','Dubois','Hartmann','Sato','Fitzgerald','Moreau','Novak','Abernathy','Quinlan','Iverson','Pryce'])[1 + ((c.rank * 11 + k * 5) % 20)] AS last_name,
           regexp_replace(c.firm_key, '[^a-z0-9]+', '', 'g') || '.example' AS domain
    FROM t_covered c CROSS JOIN generate_series(1, 3) AS k;

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT p.code, 'CONTACT', v_tpl_contact, p.first_name || ' ' || p.last_name, 'Sample contact for the CRM.', v_client, '{"crmSample":true}'::jsonb
    FROM t_person p
    UNION ALL
    SELECT 'AF-' || substr(p.code, 4), 'CONTACT_AFFILIATION', v_tpl_aff, p.first_name || ' ' || p.last_name || ' at ' || p.company_name, NULL, v_client, '{"crmSample":true}'::jsonb
    FROM t_person p
    ON CONFLICT (client_id, entity_code) DO UPDATE
    SET entity_name = EXCLUDED.entity_name, template_id = EXCLUDED.template_id, is_active = TRUE, metadata = EXCLUDED.metadata;

    -- ---------- values ----------
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, valid_from date DEFAULT DATE '2024-01-01') ON COMMIT DROP;

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT c.code, a.attr, a.val
    FROM t_covered c
    CROSS JOIN LATERAL (VALUES
        ('COMPANY_STATUS', CASE c.lead_role WHEN 'PROSPECT' THEN 'PROSPECT' ELSE 'ACTIVE' END),
        ('COMPANY_COVERAGE_TIER', CASE WHEN c.rank <= 5 THEN 'TIER_1' WHEN c.rank <= 12 THEN 'TIER_2' WHEN c.rank <= 18 THEN 'TIER_3' ELSE 'WATCH' END),
        ('COMPANY_EMAIL_DOMAINS', regexp_replace(c.firm_key, '[^a-z0-9]+', '', 'g') || '.example'),
        ('COMPANY_WEBSITE', 'https://www.' || regexp_replace(c.firm_key, '[^a-z0-9]+', '', 'g') || '.example'),
        ('COMPANY_CITY', (ARRAY['New York','Boston','Chicago','London','San Francisco','Dallas','Toronto','Greenwich'])[1 + (c.rank % 8)]),
        ('COMPANY_COUNTRY', CASE WHEN c.rank % 8 = 3 THEN 'GB' WHEN c.rank % 8 = 6 THEN 'CA' ELSE 'US' END),
        ('COMPANY_PHONE', '+1 212 555 0' || lpad((100 + c.rank)::text, 3, '0')),
        ('COMPANY_COVERAGE_OWNER', (ARRAY['Bill McMahon','Dana Ruiz','Sam Okoye'])[1 + (c.rank % 3)]),
        ('COMPANY_ROLES', CASE c.lead_role WHEN 'ADVISER' THEN 'ADVISER' WHEN 'LAW_FIRM' THEN 'LAW_FIRM' WHEN 'PROSPECT' THEN 'PROSPECT,INVESTOR' ELSE NULL END)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    -- One Tier 1 sponsor is contacted more often than its tier asks.
    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT code, 'COMPANY_CONTACT_CADENCE_DAYS', '21' FROM t_covered WHERE rank = 1;

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT p.code, a.attr, a.val
    FROM t_person p
    CROSS JOIN LATERAL (VALUES
        ('CONTACT_FIRST_NAME', p.first_name),
        ('CONTACT_LAST_NAME', p.last_name),
        ('CONTACT_EMAIL', lower(left(p.first_name, 1) || p.last_name) || '@' || p.domain),
        ('CONTACT_PHONE_WORK', '+1 212 555 ' || lpad((1000 + p.rank * 10 + p.slot)::text, 4, '0')),
        ('CONTACT_PHONE_MOBILE', CASE WHEN p.slot = 1 THEN '+1 917 555 ' || lpad((2000 + p.rank * 10)::text, 4, '0') END),
        ('CONTACT_STATUS', 'ACTIVE'),
        ('CONTACT_COVERAGE_OWNER', (ARRAY['Bill McMahon','Dana Ruiz','Sam Okoye'])[1 + (p.rank % 3)])
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;

    INSERT INTO t_val (entity_code, attribute_code, val)
    SELECT 'AF-' || substr(p.code, 4), a.attr, a.val
    FROM t_person p
    CROSS JOIN LATERAL (VALUES
        ('CRM_AFF_ROLE', CASE p.lead_role
            WHEN 'SPONSOR' THEN (ARRAY['PRINCIPAL','DEAL_LEAD','ANALYST'])[p.slot]
            WHEN 'INVESTOR' THEN (ARRAY['INVESTMENT_OFFICER','OPERATIONS','ANALYST'])[p.slot]
            WHEN 'LENDER' THEN (ARRAY['DEAL_LEAD','OPERATIONS','LEGAL'])[p.slot]
            WHEN 'ISSUER' THEN (ARRAY['FINANCE','EXECUTIVE','OPERATIONS'])[p.slot]
            WHEN 'LAW_FIRM' THEN (ARRAY['LEGAL','LEGAL','ASSISTANT'])[p.slot]
            ELSE (ARRAY['PRINCIPAL','ADVISER','ANALYST'])[p.slot] END),
        ('CRM_AFF_TITLE', CASE p.lead_role
            WHEN 'SPONSOR' THEN (ARRAY['Managing Partner','Vice President','Associate'])[p.slot]
            WHEN 'INVESTOR' THEN (ARRAY['Chief Investment Officer','Director of Operations','Investment Analyst'])[p.slot]
            WHEN 'LENDER' THEN (ARRAY['Managing Director','Loan Operations','Counsel'])[p.slot]
            WHEN 'ISSUER' THEN (ARRAY['Chief Financial Officer','Chief Executive Officer','Controller'])[p.slot]
            WHEN 'LAW_FIRM' THEN (ARRAY['Partner','Senior Associate','Legal Assistant'])[p.slot]
            ELSE (ARRAY['Managing Director','Director','Analyst'])[p.slot] END),
        ('CRM_AFF_IS_PRIMARY', CASE WHEN p.slot = 1 THEN 'true' ELSE 'false' END),
        ('CRM_AFF_START', (DATE '2018-01-15' + ((p.rank * 97 + p.slot * 31) % 2000)::int)::text)
    ) AS a(attr, val);

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE eav.entity_id = me.id AND eav.attribute_id = ar.id
      AND me.client_id = v_client
      AND EXISTS (SELECT 1 FROM t_val v WHERE v.entity_code = me.entity_code AND v.attribute_code = ar.attribute_code);

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, precedence_rank, metadata, system_from)
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           v.valid_from, DATE '9999-12-31', 100, '{"crmSample":true}'::jsonb, v.valid_from::timestamptz
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    -- ---------- links ----------
    CREATE TEMP TABLE t_rel (parent_id uuid, child_code text, rel_code text) ON COMMIT DROP;
    INSERT INTO t_rel
    SELECT r.id, f.code, r.rel_code FROM t_role r JOIN t_firm f ON f.firm_key = r.firm_key WHERE r.rel_code IS NOT NULL;
    INSERT INTO t_rel
    SELECT a.id, p.company_code, 'AFFILIATION_COMPANY'
    FROM t_person p JOIN entity_instances.master_entities a ON a.entity_code = 'AF-' || substr(p.code, 4) AND a.client_id = v_client
    UNION ALL
    SELECT a.id, p.code, 'AFFILIATION_CONTACT'
    FROM t_person p JOIN entity_instances.master_entities a ON a.entity_code = 'AF-' || substr(p.code, 4) AND a.client_id = v_client;

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata, system_from)
    SELECT DISTINCT r.parent_id, c.id, rt.relationship_name, r.rel_code, TRUE, DATE '2018-01-01', '{"crmSample":true}'::jsonb, TIMESTAMPTZ '2018-01-01 00:00:00+00'
    FROM t_rel r
    JOIN entity_instances.master_entities c ON c.entity_code = r.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = r.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = r.parent_id AND x.child_entity_id = c.id AND x.relationship_code = r.rel_code AND (x.system_to IS NULL OR x.system_to > NOW())
    );

    -- ---------- activity ----------
    DELETE FROM crm.interactions WHERE client_id = v_client AND external_id LIKE 'crm-sample-%';

    -- Each covered company: a rhythm by tier, and the last few companies go quiet 100 to 300 days ago.
    CREATE TEMP TABLE t_touch ON COMMIT DROP AS
    SELECT c.code AS company_code, c.rank, k,
           (v_end - ((CASE WHEN c.rank IN (4, 11, 17) THEN 100 + c.rank::int * 10 ELSE 0 END)
                     + k::int * (CASE WHEN c.rank <= 5 THEN 12 WHEN c.rank <= 12 THEN 26 ELSE 45 END)
                     + (c.rank::int * 3) % 9)::int)::timestamptz + make_interval(hours => 13 + (k % 5)) AS at,
           (ARRAY['EMAIL','EMAIL','MEETING','CALL','EMAIL','NOTE','EMAIL','CALL'])[1 + ((c.rank + k) % 8)] AS kind
    FROM t_covered c CROSS JOIN generate_series(0, 14) AS k;
    DELETE FROM t_touch WHERE at < (v_end - 400)::timestamptz;

    INSERT INTO crm.interactions (id, client_id, kind, subject, occurred_at, ends_at, direction, body_text, location, source, external_id, created_at, updated_at)
    SELECT gen_random_uuid(), v_client, t.kind,
           CASE t.kind
               WHEN 'EMAIL' THEN (ARRAY['Quarterly update and covenant package','Re: term sheet comments','Follow-up on diligence questions','Re: Q3 financials','Allocation and closing timeline','Re: amendment request'])[1 + ((t.rank + t.k) % 6)]
               WHEN 'MEETING' THEN (ARRAY['Annual relationship review','Management meeting','Pipeline catch-up','Site visit'])[1 + ((t.rank + t.k) % 4)]
               WHEN 'CALL' THEN (ARRAY['Call on liquidity and pipeline','Call re: amendment','Lender call','Check-in call'])[1 + ((t.rank + t.k) % 4)]
               ELSE (ARRAY['Heard they are raising a new fund','Noted change in CFO','Board seat discussion','Feedback on our terms'])[1 + ((t.rank + t.k) % 4)]
           END,
           t.at,
           CASE WHEN t.kind = 'MEETING' THEN t.at + INTERVAL '1 hour' END,
           CASE WHEN t.kind = 'EMAIL' THEN (CASE WHEN t.k % 2 = 0 THEN 'INBOUND' ELSE 'OUTBOUND' END) END,
           CASE t.kind
               WHEN 'EMAIL' THEN 'Thanks for the update. Attached are the figures for the quarter; let us know if you need anything further before the committee meets.'
               WHEN 'MEETING' THEN 'Discussed performance against plan, the pipeline for next year and how we can work together on the next deal.'
               WHEN 'CALL' THEN 'Short call. They expect to come back to us within two weeks.'
               ELSE 'Recorded after a conversation at a conference.'
           END,
           CASE WHEN t.kind = 'MEETING' THEN (ARRAY['Their office','Our office','Video call'])[1 + (t.k % 3)] END,
           CASE WHEN t.kind = 'EMAIL' THEN 'OUTLOOK' ELSE 'MANUAL' END,
           'crm-sample-' || t.company_code || '-' || t.k,
           t.at, t.at
    FROM t_touch t;

    -- Parties: the company itself and one or two of its people; emails also carry our side.
    INSERT INTO crm.interaction_parties (interaction_id, client_id, entity_id, address, display_name, party_role, is_internal)
    SELECT i.id, v_client, co.id, NULL, co.entity_name, 'TAGGED', FALSE
    FROM t_touch t
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-sample-' || t.company_code || '-' || t.k
    JOIN entity_instances.master_entities co ON co.client_id = v_client AND co.entity_code = t.company_code
    UNION ALL
    SELECT i.id, v_client, ct.id,
           lower(left(p.first_name, 1) || p.last_name) || '@' || p.domain,
           p.first_name || ' ' || p.last_name,
           CASE WHEN t.kind = 'EMAIL' THEN (CASE WHEN p.slot = 1 + (t.k % 2) AND t.k % 2 = 0 THEN 'FROM' ELSE 'TO' END)
                WHEN t.kind = 'MEETING' THEN 'ATTENDEE' ELSE 'TAGGED' END,
           FALSE
    FROM t_touch t
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-sample-' || t.company_code || '-' || t.k
    JOIN t_person p ON p.company_code = t.company_code AND (p.slot = 1 + (t.k % 2) OR (t.kind = 'MEETING' AND p.slot <= 2))
    JOIN entity_instances.master_entities ct ON ct.client_id = v_client AND ct.entity_code = p.code
    UNION ALL
    SELECT i.id, v_client, NULL,
           (ARRAY['bill','dana','sam'])[1 + (t.rank % 3)] || '@meridian.example',
           (ARRAY['Bill McMahon','Dana Ruiz','Sam Okoye'])[1 + (t.rank % 3)],
           CASE WHEN t.k % 2 = 0 THEN 'TO' ELSE 'FROM' END, TRUE
    FROM t_touch t
    JOIN crm.interactions i ON i.client_id = v_client AND i.external_id = 'crm-sample-' || t.company_code || '-' || t.k
    WHERE t.kind = 'EMAIL';

    -- Two open tasks.
    INSERT INTO crm.interactions (client_id, kind, subject, occurred_at, due_on, source, external_id, created_at, updated_at)
    SELECT v_client, 'TASK', s.subject, (v_end - 3)::timestamptz, v_end + s.days, 'MANUAL', 'crm-sample-task-' || s.n, (v_end - 3)::timestamptz, (v_end - 3)::timestamptz
    FROM (VALUES (1, 'Send our updated term sheet', 4), (2, 'Book the annual review', 12)) AS s(n, subject, days);
    INSERT INTO crm.interaction_parties (interaction_id, client_id, entity_id, display_name, party_role)
    SELECT i.id, v_client, co.id, co.entity_name, 'TAGGED'
    FROM crm.interactions i
    JOIN t_covered c ON c.rank = CASE i.external_id WHEN 'crm-sample-task-1' THEN 1 ELSE 4 END
    JOIN entity_instances.master_entities co ON co.client_id = v_client AND co.entity_code = c.code
    WHERE i.client_id = v_client AND i.external_id LIKE 'crm-sample-task-%';

    -- ---------- staged ----------
    DELETE FROM crm.staged_contacts WHERE client_id = v_client AND address LIKE '%.example' AND note IS NULL AND status = 'OPEN';
    INSERT INTO crm.staged_contacts (client_id, address, display_name, first_name, last_name, domain, company_id, company_name, seen_count, first_seen_at, last_seen_at, last_interaction_id)
    SELECT v_client, s.address, s.name, split_part(s.name, ' ', 1), split_part(s.name, ' ', 2), split_part(s.address, '@', 2),
           (SELECT co.id FROM entity_instances.master_entities co JOIN t_covered c ON c.code = co.entity_code
            WHERE co.client_id = v_client AND c.rank = s.rank),
           NULL, s.seen, (v_end - s.days)::timestamptz, (v_end - s.days / 3)::timestamptz,
           (SELECT i.id FROM crm.interactions i JOIN t_covered c ON i.external_id = 'crm-sample-' || c.code || '-0' WHERE i.client_id = v_client AND c.rank = s.rank)
    FROM (VALUES
        ('rachel.ng@' || (SELECT regexp_replace(firm_key, '[^a-z0-9]+', '', 'g') FROM t_covered WHERE rank = 1) || '.example', 'Rachel Ng', 1, 4, 40),
        ('tfoster@' || (SELECT regexp_replace(firm_key, '[^a-z0-9]+', '', 'g') FROM t_covered WHERE rank = 2) || '.example', 'Tom Foster', 2, 2, 25),
        ('l.marchetti@' || (SELECT regexp_replace(firm_key, '[^a-z0-9]+', '', 'g') FROM t_covered WHERE rank = 6) || '.example', 'Lucia Marchetti', 6, 1, 9),
        ('deals@unknownbank.example', NULL, NULL, 3, 60)
    ) AS s(address, name, rank, seen, days)
    ON CONFLICT (client_id, address) DO NOTHING;
END $$;

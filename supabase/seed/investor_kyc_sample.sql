-- Sample KYC records on the investor sample (docs/INVESTOR_KYC_AML.md, build
-- step 2). Needs 20270450110000, investor_surface_sample.sql and
-- investor_kyc_policy.sql. Safe to run again: a rerun replaces what this seed
-- wrote, and nothing else.
--
-- Each investor's hand-set KYC status from the investor sample now has the
-- case behind it (decision 3: a status is written only by a case decision):
--
--   Cleared      an approved case, with its requirements verified, the investor
--                screened clear, and the rating, approval date and next review
--   Refresh due  an approved case whose next review has passed
--                (Brandt Holdings, Sterling Wealth Platform)
--   In review    an approved earlier case and an open one: a periodic refresh
--                for Marlow Family Office with a PEP hit to decide, and a change
--                of ownership for Castellan Life Assurance awaiting documents
--   Not started  no case (Holloway Family Office)
--
-- Parties and roles: ownership chains for the family offices and funds of
-- funds (Brandt through a Cayman holding company, Calder's trustee, settlor
-- and beneficiaries, Marlow's owners, Tamarind's general partner), and a
-- senior managing official and signatory for each institution.
--
-- Also: an ongoing monitoring sanctions hit on Tamarind's controller, still
-- open, so Tamarind stands On hold; an adverse media hit on Brandt decided a
-- false positive in 2023; an open AML alert on a third-party payment for
-- Sterling; and Pioneer OC: Overseas Feeder's administrator runs KYC on its
-- investors, so each has an Administrator report case for that fund.
--
-- Each hit carries the list record's profile (born, nationality, residence,
-- other names, programme) so it can be compared with the party.
--
-- Every value is stamped with the date it became known, so an earlier
-- Knowledge date shows the investor as it stood then. Identity details are
-- invented.

CREATE OR REPLACE FUNCTION pg_temp.kyc_sample_flush(p_client uuid, p_src uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT t.entity_code, t.domain_code, dt.id, t.entity_name, t.description, p_client, TRUE, '{"kycSample": true}'::jsonb
    FROM t_ent t LEFT JOIN metadata_register.domain_templates dt ON dt.template_code = t.domain_code || '_STANDARD'
    ON CONFLICT (client_id, entity_code) DO UPDATE SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description,
        template_id = COALESCE(EXCLUDED.template_id, master_entities.template_id), is_active = TRUE, updated_at = now();

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata, system_from, system_to
    )
    SELECT me.id, me.client_id, ar.id, p_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v.known_from, DATE '9999-12-31', 100, '{"kycSample": true}'::jsonb, v.known_from::timestamptz,
           COALESCE(v.known_to::timestamptz, TIMESTAMPTZ '9999-12-31 23:59:59+00')
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = p_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code
    -- A value a record already holds from another seed or source is kept.
    WHERE NOT EXISTS (
        SELECT 1 FROM golden_master.entity_attribute_values held
        WHERE held.entity_id = me.id AND held.attribute_id = ar.id
          AND held.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
          AND COALESCE(held.metadata ->> 'kycSample', 'false') <> 'true'
    );

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, metadata, system_from)
    SELECT p.id, ch.id, rt.relationship_name, t.rel_code, TRUE, t.valid_from, DATE '9999-12-31', '{"kycSample": true}'::jsonb, t.valid_from::timestamptz
    FROM t_rel t
    JOIN entity_instances.master_entities p ON p.entity_code = t.parent_code AND p.client_id = p_client
    JOIN entity_instances.master_entities ch ON ch.entity_code = t.child_code AND ch.client_id = p_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = t.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships r
        WHERE r.parent_entity_id = p.id AND r.child_entity_id = ch.id AND r.relationship_code = t.rel_code
    );

    TRUNCATE t_ent, t_val, t_rel;
END;
$$;

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_policy kyc.policies;
    c record;
    q record;
    v_inv uuid;
    v_risk jsonb;
    v_rating text;
    v_code text;
    v_n int;
    v_status text;
    v_received date;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    SELECT * INTO v_policy FROM kyc.policies WHERE client_id = v_client;
    IF v_client IS NULL OR v_src IS NULL OR v_policy.id IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HALY-INV-holloway') THEN
        RAISE NOTICE 'Skipping the KYC sample: client %, source %, the KYC policy or the investor sample is missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, known_from date, known_to date) ON COMMIT DROP;
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text, valid_from date) ON COMMIT DROP;

    -- Rerunning replaces what this seed wrote.
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.metadata ->> 'kycSample' = 'true';

    -- ---------- investors: legal form, tax classes, eligibility, the case behind their status ----------
    -- decided: the day the last approved case was decided. open_type / open_on: an open case.
    CREATE TEMP TABLE t_inv (code text, legal_form text, fatca text, crs text, eligibility text,
                             decided date, open_type text, open_trigger text, open_status text, open_on date) ON COMMIT DROP;
    INSERT INTO t_inv VALUES
        ('HSCF2-INV-ashford',   'TRUST',        'EXEMPT_BENEFICIAL_OWNER', NULL, 'QUALIFIED_PURCHASER', DATE '2025-06-10', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-brandt',    'LLC',          'US_PERSON',      NULL,           'QUALIFIED_PURCHASER', DATE '2023-09-15', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-calder',    'TRUST',        'US_PERSON',      NULL,           'ACCREDITED',          DATE '2024-03-12', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-crestline', 'CORPORATION',  'US_PERSON',      NULL,           'QUALIFIED_PURCHASER', DATE '2025-11-03', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-eastbrook', 'PENSION_PLAN', 'EXEMPT_BENEFICIAL_OWNER', NULL, 'QUALIFIED_PURCHASER', DATE '2025-05-12', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-gp',        'LLC',          'US_PERSON',      NULL,           'QUALIFIED_PURCHASER', DATE '2025-01-08', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-lakeshore', 'CORPORATION',  'US_PERSON',      NULL,           'QUALIFIED_PURCHASER', DATE '2025-02-20', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-marlow',    'CORPORATION',  'PASSIVE_NFFE',   'PASSIVE_NFE',  'PROFESSIONAL',        DATE '2023-01-10', 'PERIODIC_REFRESH', NULL, 'IN_REVIEW', DATE '2026-11-02'),
        ('HSCF2-INV-northgate', 'PENSION_PLAN', 'EXEMPT_BENEFICIAL_OWNER', NULL, 'QUALIFIED_PURCHASER', DATE '2025-03-04', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-oakhaven',  'FOUNDATION',   'EXEMPT_BENEFICIAL_OWNER', NULL, 'QUALIFIED_PURCHASER', DATE '2026-07-09', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-pinnacle',  'CORPORATION',  'PARTICIPATING_FFI', 'FINANCIAL_INSTITUTION', 'PROFESSIONAL', DATE '2025-05-27', NULL, NULL, NULL, NULL),
        ('HSCF2-INV-sterling',  'CORPORATION',  'US_PERSON',      NULL,           'QUALIFIED_PURCHASER', DATE '2022-10-04', NULL, NULL, NULL, NULL),
        ('HALY-INV-kestrel',    'PENSION_PLAN', 'EXEMPT_BENEFICIAL_OWNER', NULL, 'QUALIFIED_PURCHASER', DATE '2024-06-14', NULL, NULL, NULL, NULL),
        ('HALY-INV-wyndham',    'TRUST',        'EXEMPT_BENEFICIAL_OWNER', NULL, 'QUALIFIED_PURCHASER', DATE '2024-06-12', NULL, NULL, NULL, NULL),
        ('HALY-INV-norvik',     'PENSION_PLAN', 'EXEMPT_BENEFICIAL_OWNER', 'FINANCIAL_INSTITUTION', 'PROFESSIONAL', DATE '2024-09-16', NULL, NULL, NULL, NULL),
        ('HALY-INV-castellan',  'CORPORATION',  'PARTICIPATING_FFI', 'FINANCIAL_INSTITUTION', 'PROFESSIONAL', DATE '2024-06-10', 'TRIGGER_EVENT', 'OWNERSHIP_CHANGE', 'AWAITING_INVESTOR', DATE '2026-11-20'),
        ('HALY-INV-tamarind',   'PARTNERSHIP',  'PARTICIPATING_FFI', 'FINANCIAL_INSTITUTION', 'PROFESSIONAL', DATE '2024-09-18', NULL, NULL, NULL, NULL),
        ('HALY-INV-holloway',   'LLC',          'US_PERSON',      NULL,           'ACCREDITED',          NULL, NULL, NULL, NULL, NULL);

    -- ---------- parties ----------
    -- code suffix, name, kind, residence / incorporation, nationality, PEP class and position, bearer shares,
    -- birth date, ID type, ID number, ID expiry, verified.
    CREATE TEMP TABLE t_party (code text, name text, kind text, country text, nationality text, pep text, pep_position text,
                               bearer boolean, born date, id_type text, id_number text, id_expires date, verified text, known date) ON COMMIT DROP;
    INSERT INTO t_party VALUES
        ('brandt-holdco', 'Brandt Family Holdings Ltd',  'LEGAL_ENTITY',   'KY', NULL, NULL, NULL, FALSE, NULL, 'COMPANY_REGISTRATION', 'KY-CR-318842', NULL, 'DOCUMENT', DATE '2022-08-20'),
        ('peter-brandt',  'Peter Brandt',                'NATURAL_PERSON', 'US', 'US', 'NOT_PEP', NULL, NULL, DATE '1961-04-02', 'PASSPORT', '548120377', DATE '2031-05-18', 'CERTIFIED_COPY', DATE '2022-08-20'),
        ('laura-brandt',  'Laura Brandt',                'NATURAL_PERSON', 'US', 'US', 'NOT_PEP', NULL, NULL, DATE '1964-11-23', 'PASSPORT', '561904428', DATE '2026-12-30', 'CERTIFIED_COPY', DATE '2022-08-20'),
        ('calder-trustco','Calder Trust Company',        'LEGAL_ENTITY',   'US', NULL, NULL, NULL, FALSE, NULL, 'COMPANY_REGISTRATION', 'DE-7712045', NULL, 'DOCUMENT', DATE '2023-03-01'),
        ('george-calder', 'George Calder',               'NATURAL_PERSON', 'US', 'US', 'NOT_PEP', NULL, NULL, DATE '1952-02-14', 'PASSPORT', '502277319', DATE '2029-09-01', 'CERTIFIED_COPY', DATE '2023-03-01'),
        ('emma-calder',   'Emma Calder',                 'NATURAL_PERSON', 'US', 'US', 'NOT_PEP', NULL, NULL, DATE '1984-07-30', 'PASSPORT', '533018812', DATE '2030-02-11', 'ELECTRONIC', DATE '2023-03-01'),
        ('lucas-calder',  'Lucas Calder',                'NATURAL_PERSON', 'US', 'US', 'NOT_PEP', NULL, NULL, DATE '1987-01-19', 'DRIVING_LICENCE', 'C4410-77215', DATE '2027-01-19', 'ELECTRONIC', DATE '2023-03-01'),
        ('henry-marlow',  'Henry Marlow',                'NATURAL_PERSON', 'GB', 'GB', 'FOREIGN', 'Former Minister of State, UK Department for Business (2015-2019)', NULL, DATE '1958-09-05', 'PASSPORT', '120447815', DATE '2029-03-22', 'CERTIFIED_COPY', DATE '2022-01-05'),
        ('sofia-marlow',  'Sofia Marlow',                'NATURAL_PERSON', 'MC', 'GB', 'RCA', 'Spouse of Henry Marlow', NULL, DATE '1962-03-17', 'PASSPORT', '120899346', DATE '2028-08-14', 'CERTIFIED_COPY', DATE '2022-01-05'),
        ('tamarind-gp',   'Tamarind GP Pte. Ltd.',       'LEGAL_ENTITY',   'SG', NULL, NULL, NULL, FALSE, NULL, 'COMPANY_REGISTRATION', '201934417K', NULL, 'DOCUMENT', DATE '2024-09-01'),
        ('wei-lim',       'Lim Wei Jie',                 'NATURAL_PERSON', 'SG', 'SG', 'NOT_PEP', NULL, NULL, DATE '1975-12-08', 'PASSPORT', 'K2280419Q', DATE '2032-04-03', 'CERTIFIED_COPY', DATE '2024-09-01'),
        ('sterling-group','Sterling Group Inc.',         'LEGAL_ENTITY',   'US', NULL, NULL, NULL, FALSE, NULL, 'COMPANY_REGISTRATION', 'DE-5530981', NULL, 'DOCUMENT', DATE '2021-09-20'),
        ('rachel-ortiz',  'Rachel Ortiz',                'NATURAL_PERSON', 'US', 'US', 'NOT_PEP', NULL, NULL, DATE '1971-06-25', 'PASSPORT', '590133207', DATE '2030-10-09', 'ELECTRONIC', DATE '2021-09-20'),
        ('holloway-owner','James Holloway',              'NATURAL_PERSON', 'US', 'US', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'NOT_VERIFIED', DATE '2024-09-25'),
        ('castellan-hold','Castellan Group plc',         'LEGAL_ENTITY',   'GB', NULL, NULL, NULL, FALSE, NULL, 'COMPANY_REGISTRATION', '04418230', NULL, 'DOCUMENT', DATE '2024-06-01'),
        ('castellan-new', 'Harrow Bay Holdings Ltd',     'LEGAL_ENTITY',   'BM', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'NOT_VERIFIED', DATE '2026-11-18');

    -- One senior managing official and one signatory for each institution, named after the investor.
    CREATE TEMP TABLE t_official (inv text, code text, name text, known date) ON COMMIT DROP;
    INSERT INTO t_official VALUES
        ('HSCF2-INV-ashford',   'ashford-cio',   'Margaret Holt',     DATE '2021-06-01'),
        ('HSCF2-INV-crestline', 'crestline-cio', 'Daniel Reyes',      DATE '2020-10-20'),
        ('HSCF2-INV-eastbrook', 'eastbrook-cio', 'Priya Natarajan',   DATE '2019-05-01'),
        ('HSCF2-INV-gp',        'gp-coo',        'Thomas Avery',      DATE '2019-01-01'),
        ('HSCF2-INV-lakeshore', 'lakeshore-cio', 'Karen Whitfield',   DATE '2021-02-01'),
        ('HSCF2-INV-northgate', 'northgate-cio', 'Samuel Okafor',     DATE '2019-02-15'),
        ('HSCF2-INV-oakhaven',  'oakhaven-ed',   'Ruth Lindqvist',    DATE '2023-07-01'),
        ('HSCF2-INV-pinnacle',  'pinnacle-cio',  'Andrew Mercer',     DATE '2022-05-10'),
        ('HALY-INV-kestrel',    'kestrel-cio',   'Monica Alvarez',    DATE '2024-06-01'),
        ('HALY-INV-wyndham',    'wyndham-cio',   'Edward Tan',        DATE '2024-06-01'),
        ('HALY-INV-norvik',     'norvik-cio',    'Ingrid Solberg',    DATE '2024-09-01'),
        ('HALY-INV-castellan',  'castellan-cio', 'Oliver Grant',      DATE '2024-06-01');

    INSERT INTO t_party
    SELECT o.code, o.name, 'NATURAL_PERSON', CASE WHEN i.code = 'HALY-INV-norvik' THEN 'NO' WHEN i.code IN ('HALY-INV-castellan') THEN 'GB'
                                                  WHEN i.code = 'HSCF2-INV-pinnacle' THEN 'BM' ELSE 'US' END,
           NULL, 'NOT_PEP', NULL, NULL, NULL, NULL, NULL, NULL, 'ELECTRONIC', o.known
    FROM t_official o JOIN t_inv i ON i.code = o.inv;

    -- roles: investor, party, role, direct ownership, held through, since
    CREATE TEMP TABLE t_role (inv text, party text, role text, pct numeric, through text, since date, until date) ON COMMIT DROP;
    INSERT INTO t_role VALUES
        ('HSCF2-INV-brandt',   'brandt-holdco',  'OWNER',      100, NULL,            DATE '2022-08-20', NULL),
        ('HSCF2-INV-brandt',   'peter-brandt',   'OWNER',      70,  'brandt-holdco', DATE '2022-08-20', NULL),
        ('HSCF2-INV-brandt',   'laura-brandt',   'OWNER',      30,  'brandt-holdco', DATE '2022-08-20', NULL),
        ('HSCF2-INV-brandt',   'peter-brandt',   'CONTROLLER', NULL, NULL,           DATE '2022-08-20', NULL),
        ('HSCF2-INV-brandt',   'laura-brandt',   'SIGNATORY',  NULL, NULL,           DATE '2022-08-20', NULL),
        ('HSCF2-INV-calder',   'calder-trustco', 'TRUSTEE',    NULL, NULL,           DATE '2023-03-01', NULL),
        ('HSCF2-INV-calder',   'george-calder',  'SETTLOR',    NULL, NULL,           DATE '2023-03-01', NULL),
        ('HSCF2-INV-calder',   'george-calder',  'CONTROLLER', NULL, NULL,           DATE '2023-03-01', NULL),
        ('HSCF2-INV-calder',   'emma-calder',    'BENEFICIARY', 50, NULL,            DATE '2023-03-01', NULL),
        ('HSCF2-INV-calder',   'lucas-calder',   'BENEFICIARY', 50, NULL,            DATE '2023-03-01', NULL),
        ('HSCF2-INV-marlow',   'henry-marlow',   'OWNER',      55,  NULL,            DATE '2022-01-05', NULL),
        ('HSCF2-INV-marlow',   'sofia-marlow',   'OWNER',      45,  NULL,            DATE '2022-01-05', NULL),
        ('HSCF2-INV-marlow',   'henry-marlow',   'DIRECTOR',   NULL, NULL,           DATE '2022-01-05', NULL),
        ('HSCF2-INV-marlow',   'sofia-marlow',   'SIGNATORY',  NULL, NULL,           DATE '2022-01-05', NULL),
        ('HALY-INV-tamarind',  'tamarind-gp',    'GENERAL_PARTNER', NULL, NULL,      DATE '2024-09-01', NULL),
        ('HALY-INV-tamarind',  'wei-lim',        'CONTROLLER', NULL, NULL,           DATE '2024-09-01', NULL),
        ('HALY-INV-tamarind',  'wei-lim',        'SIGNATORY',  NULL, NULL,           DATE '2024-09-01', NULL),
        ('HSCF2-INV-sterling', 'sterling-group', 'OWNER',      100, NULL,            DATE '2021-09-20', NULL),
        ('HSCF2-INV-sterling', 'rachel-ortiz',   'SENIOR_MANAGING_OFFICIAL', NULL, NULL, DATE '2021-09-20', NULL),
        ('HSCF2-INV-sterling', 'rachel-ortiz',   'SIGNATORY',  NULL, NULL,           DATE '2021-09-20', NULL),
        ('HALY-INV-holloway',  'holloway-owner', 'OWNER',      100, NULL,            DATE '2024-09-25', NULL),
        -- Castellan's parent sold 40% to a Bermuda holding company in November 2026: the trigger event.
        ('HALY-INV-castellan', 'castellan-hold', 'OWNER',      100, NULL,            DATE '2024-06-01', DATE '2026-11-17'),
        ('HALY-INV-castellan', 'castellan-hold', 'OWNER',      60,  NULL,            DATE '2026-11-18', NULL),
        ('HALY-INV-castellan', 'castellan-new',  'OWNER',      40,  NULL,            DATE '2026-11-18', NULL);
    INSERT INTO t_role SELECT o.inv, o.code, 'SENIOR_MANAGING_OFFICIAL', NULL, NULL, o.known, NULL FROM t_official o;
    INSERT INTO t_role SELECT o.inv, o.code, 'SIGNATORY', NULL, NULL, o.known, NULL FROM t_official o;

    FOR c IN SELECT * FROM t_party LOOP
        v_code := 'KYC-PARTY-' || c.code;
        INSERT INTO t_ent VALUES (v_code, 'KYC_PARTY', c.name, 'A party of an investor.');
        INSERT INTO t_val
        SELECT v_code, a, x, c.known, NULL::date FROM (VALUES
            ('KYCPARTY_KIND', c.kind), ('KYCPARTY_LEGAL_NAME', c.name),
            (CASE WHEN c.kind = 'NATURAL_PERSON' THEN 'KYCPARTY_RESIDENCE' ELSE 'KYCPARTY_INCORPORATED_IN' END, c.country),
            ('KYCPARTY_NATIONALITY', c.nationality), ('KYCPARTY_PEP_CLASS', c.pep), ('KYCPARTY_PEP_POSITION', c.pep_position),
            ('KYCPARTY_BEARER_SHARES', c.bearer::text), ('KYCPARTY_BIRTH_DATE', c.born::text), ('KYCPARTY_ID_TYPE', c.id_type),
            ('KYCPARTY_ID_NUMBER', c.id_number), ('KYCPARTY_ID_EXPIRES_ON', c.id_expires::text), ('KYCPARTY_VERIFIED', c.verified)
        ) AS v(a, x) WHERE x IS NOT NULL;
    END LOOP;

    v_n := 0;
    FOR c IN SELECT r.*, p.name AS party_name, me.entity_name AS inv_name
             FROM t_role r JOIN t_party p ON p.code = r.party
             JOIN entity_instances.master_entities me ON me.client_id = v_client AND me.entity_code = r.inv
             ORDER BY r.inv, r.party, r.role, r.since LOOP
        v_n := v_n + 1;
        v_code := 'KYC-ROLE-' || split_part(c.inv, '-INV-', 2) || '-' || c.party || '-' || lower(c.role) || CASE WHEN c.since > DATE '2026-01-01' THEN '-2026' ELSE '' END;
        INSERT INTO t_ent VALUES (v_code, 'KYC_PARTY_ROLE', c.party_name || ' · ' || initcap(replace(lower(c.role), '_', ' ')) || ' of ' || c.inv_name,
                                  c.party_name || '''s role in ' || c.inv_name || '.');
        INSERT INTO t_val
        SELECT v_code, a, x, c.since, NULL::date FROM (VALUES
            ('KYCROLE_TYPE', c.role), ('KYCROLE_OWNERSHIP_PCT', c.pct::text), ('KYCROLE_START', c.since::text), ('KYCROLE_END', c.until::text)
        ) AS v(a, x) WHERE x IS NOT NULL;
        INSERT INTO t_rel VALUES (v_code, c.inv, 'KYCROLE_INVESTOR', c.since), (v_code, 'KYC-PARTY-' || c.party, 'KYCROLE_PARTY', c.since);
        IF c.through IS NOT NULL THEN
            INSERT INTO t_rel VALUES (v_code, 'KYC-PARTY-' || c.through, 'KYCROLE_THROUGH', c.since);
        END IF;
    END LOOP;

    -- Investor profile fields, known from the day the relationship's paperwork came in.
    INSERT INTO t_val
    SELECT i.code, v.a, v.x, COALESCE(i.decided, DATE '2024-09-25'), NULL::date
    FROM t_inv i CROSS JOIN LATERAL (VALUES
        ('INVESTOR_LEGAL_FORM', i.legal_form), ('INVESTOR_FATCA_CLASS', i.fatca), ('INVESTOR_CRS_CLASS', i.crs),
        ('INVESTOR_ELIGIBILITY', i.eligibility), ('INVESTOR_ONGOING_MONITORING', CASE WHEN i.decided IS NOT NULL THEN 'true' END)
    ) AS v(a, x) WHERE v.x IS NOT NULL;

    -- Pioneer OC: Overseas Feeder's administrator runs KYC on its investors.
    INSERT INTO t_val VALUES ('HALY-FUND-POC-OVS', 'FUND_KYC_PERFORMED_BY', 'ADMINISTRATOR', DATE '2025-03-01', NULL);

    PERFORM pg_temp.kyc_sample_flush(v_client, v_src);

    -- ---------- the approved case behind each status, scored as it was then ----------
    FOR c IN SELECT i.*, me.id AS inv_id, me.entity_name AS inv_name, split_part(i.code, '-INV-', 2) AS short
             FROM t_inv i JOIN entity_instances.master_entities me ON me.client_id = v_client AND me.entity_code = i.code
             WHERE i.decided IS NOT NULL ORDER BY i.code LOOP
        v_risk := kyc.assess_risk(c.inv_id, c.decided, now());
        v_rating := v_risk ->> 'rating';
        v_code := 'KYC-CASE-' || c.short || '-' || extract(year FROM c.decided)::int;
        INSERT INTO t_ent VALUES (v_code, 'KYC_CASE', c.inv_name || ' · KYC ' || to_char(c.decided, 'Mon YYYY'),
                                  'KYC review of ' || c.inv_name || ', approved ' || to_char(c.decided, 'DD Mon YYYY') || '.');
        INSERT INTO t_val
        SELECT v_code, a, x, c.decided - 21, CASE WHEN a = 'KYCCASE_STATUS' THEN c.decided END FROM (VALUES
            ('KYCCASE_TYPE', CASE WHEN c.decided - 60 < (SELECT min(r.since) FROM t_role r WHERE r.inv = c.code) THEN 'ONBOARDING' ELSE 'PERIODIC_REFRESH' END),
            ('KYCCASE_STATUS', 'IN_REVIEW'), ('KYCCASE_DUE_LEVEL', v_policy.due_level_by_rating ->> v_rating),
            ('KYCCASE_OPENED_ON', (c.decided - 21)::text), ('KYCCASE_DUE_ON', (c.decided - 21 + 30)::text)
        ) AS v(a, x);
        INSERT INTO t_val
        SELECT v_code, a, x, c.decided, NULL::date FROM (VALUES
            ('KYCCASE_STATUS', 'APPROVED'), ('KYCCASE_RISK_SCORE', v_risk ->> 'score'),
            ('KYCCASE_RISK_PROPOSED', v_rating), ('KYCCASE_RISK_APPROVED', v_rating),
            ('KYCCASE_DECISION_NOTE', 'Requirements verified and every name screened clear or decided. Rating as scored.'),
            ('KYCCASE_DECIDED_ON', c.decided::text),
            ('KYCCASE_DECIDED_BY', CASE WHEN v_rating = 'HIGH' THEN 'Compliance officer; Head of compliance' ELSE 'Compliance officer' END)
        ) AS v(a, x);
        INSERT INTO t_rel VALUES (v_code, c.code, 'KYCCASE_INVESTOR', c.decided - 21);

        -- The decision's write on the investor.
        INSERT INTO t_val VALUES
            (c.code, 'INVESTOR_RISK_RATING', v_rating, c.decided, NULL),
            (c.code, 'INVESTOR_KYC_APPROVED_ON', c.decided::text, c.decided, NULL),
            (c.code, 'INVESTOR_KYC_NEXT_REVIEW', (c.decided + make_interval(months => (v_policy.refresh_months ->> v_rating)::int))::date::text, c.decided, NULL);

        -- Its requirements, verified a week before the decision.
        FOR q IN SELECT * FROM kyc.requirements_for(c.inv_id, v_policy.due_level_by_rating ->> v_rating, c.decided, now()) LOOP
            v_received := c.decided - 14;
            INSERT INTO t_ent VALUES (v_code || '-' || q.rule_code || COALESCE('-' || left(q.party_id::text, 8), ''), 'KYC_REQUIREMENT',
                (SELECT v.value_label FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
                  WHERE l.list_code = 'KYC_REQUIREMENT_TYPE' AND v.value_code = q.requirement_type)
                || COALESCE(' · ' || (SELECT entity_name FROM entity_instances.master_entities WHERE id = q.party_id), '') || ' · ' || c.inv_name,
                q.description);
            INSERT INTO t_val
            SELECT v_code || '-' || q.rule_code || COALESCE('-' || left(q.party_id::text, 8), ''), a, x, c.decided - 7, NULL::date FROM (VALUES
                ('KYCREQ_TYPE', q.requirement_type), ('KYCREQ_STATUS', 'VERIFIED'), ('KYCREQ_RULE', q.rule_code),
                ('KYCREQ_REQUESTED_ON', (c.decided - 20)::text), ('KYCREQ_RECEIVED_ON', v_received::text),
                ('KYCREQ_VERIFIED_ON', (c.decided - 7)::text), ('KYCREQ_VERIFIED_BY', 'Compliance officer'),
                ('KYCREQ_EXPIRES_ON', CASE WHEN q.validity_months IS NOT NULL THEN (v_received + make_interval(months => q.validity_months))::date::text
                                           WHEN q.requirement_type = 'CERTIFIED_ID' THEN kyc.value_of(q.party_id, 'KYCPARTY_ID_EXPIRES_ON', c.decided, now()) END)
            ) AS v(a, x) WHERE x IS NOT NULL;
            INSERT INTO t_rel VALUES (v_code || '-' || q.rule_code || COALESCE('-' || left(q.party_id::text, 8), ''), v_code, 'KYCREQ_CASE', c.decided - 20);
            IF q.party_id IS NOT NULL THEN
                INSERT INTO t_rel SELECT v_code || '-' || q.rule_code || '-' || left(q.party_id::text, 8), me.entity_code, 'KYCREQ_PARTY', c.decided - 20
                FROM entity_instances.master_entities me WHERE me.id = q.party_id;
            END IF;
        END LOOP;

        -- The investor screened clear for the case, and each of its parties.
        INSERT INTO t_ent VALUES ('KYC-SCR-' || c.short || '-' || extract(year FROM c.decided)::int, 'SCREENING_RESULT',
                                  c.inv_name || ' · World-Check · ' || to_char(c.decided - 18, 'DD Mon YYYY'), 'Screening of ' || c.inv_name || '.');
        INSERT INTO t_val
        SELECT 'KYC-SCR-' || c.short || '-' || extract(year FROM c.decided)::int, a, x, c.decided - 18, NULL::date FROM (VALUES
            ('SCREEN_PROVIDER', 'WORLD_CHECK'), ('SCREEN_PROVIDER_REF', 'WC1-' || upper(left(md5(c.code || c.decided), 10))),
            ('SCREEN_LISTS', 'SANCTIONS'), ('SCREEN_LISTS', 'PEP'), ('SCREEN_LISTS', 'ADVERSE_MEDIA'),
            ('SCREEN_RUN_AT', (c.decided - 18)::text || 'T14:00:00Z'), ('SCREEN_KIND', CASE WHEN c.decided - 60 < (SELECT min(r.since) FROM t_role r WHERE r.inv = c.code) THEN 'INITIAL' ELSE 'RESCREEN' END),
            ('SCREEN_NAME_USED', c.inv_name), ('SCREEN_HIT_COUNT', '0'), ('SCREEN_OUTCOME', 'CLEAR'), ('SCREEN_SUBJECT_IS_PARTY', 'false')
        ) AS v(a, x);
        INSERT INTO t_rel VALUES
            ('KYC-SCR-' || c.short || '-' || extract(year FROM c.decided)::int, c.code, 'SCREEN_SUBJECT_INVESTOR', c.decided - 18),
            ('KYC-SCR-' || c.short || '-' || extract(year FROM c.decided)::int, v_code, 'SCREEN_CASE', c.decided - 18);
        FOR q IN SELECT DISTINCT r.party, p.name FROM t_role r JOIN t_party p ON p.code = r.party
                 WHERE r.inv = c.code AND r.since <= c.decided ORDER BY r.party LOOP
            INSERT INTO t_ent VALUES ('KYC-SCR-' || q.party || '-' || extract(year FROM c.decided)::int, 'SCREENING_RESULT',
                                      q.name || ' · World-Check · ' || to_char(c.decided - 18, 'DD Mon YYYY'), 'Screening of ' || q.name || ', a party of ' || c.inv_name || '.');
            INSERT INTO t_val
            SELECT 'KYC-SCR-' || q.party || '-' || extract(year FROM c.decided)::int, a, x, c.decided - 18, NULL::date FROM (VALUES
                ('SCREEN_PROVIDER', 'WORLD_CHECK'), ('SCREEN_PROVIDER_REF', 'WC1-' || upper(left(md5(q.party || c.decided), 10))),
                ('SCREEN_LISTS', 'SANCTIONS'), ('SCREEN_LISTS', 'PEP'), ('SCREEN_LISTS', 'ADVERSE_MEDIA'),
                ('SCREEN_RUN_AT', (c.decided - 18)::text || 'T14:05:00Z'), ('SCREEN_KIND', 'INITIAL'),
                ('SCREEN_NAME_USED', q.name), ('SCREEN_HIT_COUNT', CASE WHEN q.party IN ('peter-brandt', 'henry-marlow') THEN '1' ELSE '0' END),
                ('SCREEN_OUTCOME', CASE WHEN q.party = 'henry-marlow' THEN 'CONFIRMED_MATCH' ELSE 'CLEAR' END), ('SCREEN_SUBJECT_IS_PARTY', 'true')
            ) AS v(a, x);
            INSERT INTO t_rel VALUES
                ('KYC-SCR-' || q.party || '-' || extract(year FROM c.decided)::int, 'KYC-PARTY-' || q.party, 'SCREEN_SUBJECT_PARTY', c.decided - 18),
                ('KYC-SCR-' || q.party || '-' || extract(year FROM c.decided)::int, v_code, 'SCREEN_CASE', c.decided - 18);
        END LOOP;
    END LOOP;

    -- Peter Brandt: a 2023 adverse media hit, decided a false positive (a namesake in a fraud report).
    INSERT INTO t_ent VALUES ('KYC-HIT-peter-brandt-2023', 'SCREENING_HIT', 'Peter Brandt · Adverse media · 2023', 'A potential adverse media match on Peter Brandt.');
    INSERT INTO t_val VALUES
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_MATCHED_NAME', 'Peter J. Brandt', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_LIST_TYPE', 'ADVERSE_MEDIA', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_LIST_SOURCE', 'Regional newspaper, 2019', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_SCORE', '71', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_MATCHED_ON', 'Name', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_DETAILS', 'Born 1979, resident in Oregon, named in a 2019 report of a contractor fraud.', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_LIST_BORN', '1979', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_LIST_RESIDENCE', 'US', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_PROGRAMME', 'Contractor fraud report, 2019', DATE '2023-08-28', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_DISPOSITION', 'OPEN', DATE '2023-08-28', DATE '2023-09-05'),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_DISPOSITION', 'FALSE_POSITIVE', DATE '2023-09-05', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_REASON', 'Born 1979 in Oregon; our Peter Brandt was born 1961 and lives in Connecticut.', DATE '2023-09-05', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_DECIDED_BY', 'Compliance officer', DATE '2023-09-05', NULL),
        ('KYC-HIT-peter-brandt-2023', 'SCRHIT_DECIDED_ON', '2023-09-05', DATE '2023-09-05', NULL);
    INSERT INTO t_rel VALUES ('KYC-HIT-peter-brandt-2023', 'KYC-SCR-peter-brandt-2023', 'SCRHIT_RESULT', DATE '2023-08-28');

    -- Henry Marlow: a PEP match, confirmed true in 2023 (he is the former minister).
    INSERT INTO t_ent VALUES ('KYC-HIT-henry-marlow-2023', 'SCREENING_HIT', 'Henry Marlow · PEP · 2022', 'Henry Marlow''s PEP record.');
    INSERT INTO t_val VALUES
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_MATCHED_NAME', 'Henry Charles Marlow', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_LIST_TYPE', 'PEP', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_LIST_SOURCE', 'World-Check PEP', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_SCORE', '98', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_MATCHED_ON', 'Name', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_MATCHED_ON', 'Date of birth', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_DETAILS', 'Minister of State, UK Department for Business, 2015-2019. Born 5 September 1958.', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_LIST_BORN', '1958-09-05', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_LIST_NATIONALITY', 'GB', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_LIST_RESIDENCE', 'GB', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_PROGRAMME', 'Minister of State, UK Department for Business (2015-2019)', DATE '2022-12-23', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_DISPOSITION', 'OPEN', DATE '2022-12-23', DATE '2023-01-06'),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_DISPOSITION', 'TRUE_MATCH', DATE '2023-01-06', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_REASON', 'Same name and date of birth as his passport. Relationship accepted under enhanced due diligence.', DATE '2023-01-06', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_DECIDED_BY', 'Compliance officer', DATE '2023-01-06', NULL),
        ('KYC-HIT-henry-marlow-2023', 'SCRHIT_DECIDED_ON', '2023-01-06', DATE '2023-01-06', NULL);
    INSERT INTO t_rel VALUES ('KYC-HIT-henry-marlow-2023', 'KYC-SCR-henry-marlow-2023', 'SCRHIT_RESULT', DATE '2022-12-23');

    -- Tamarind: ongoing monitoring flagged its controller against a sanctions list on 10 December 2026. Still open.
    INSERT INTO t_ent VALUES
        ('KYC-SCR-wei-lim-2026-12', 'SCREENING_RESULT', 'Lim Wei Jie · World-Check monitoring · 10 Dec 2026', 'Ongoing monitoring alert on Lim Wei Jie, controller of Tamarind Capital Partners.'),
        ('KYC-HIT-wei-lim-2026-12', 'SCREENING_HIT', 'Lim Wei Jie · Sanctions · Dec 2026', 'A potential sanctions match on Lim Wei Jie.');
    INSERT INTO t_val VALUES
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_PROVIDER', 'WORLD_CHECK', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_PROVIDER_REF', 'WC1-MON-55B0E31A', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_LISTS', 'SANCTIONS', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_RUN_AT', '2026-12-10T06:12:00Z', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_KIND', 'MONITORING', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_NAME_USED', 'Lim Wei Jie', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_HIT_COUNT', '1', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_OUTCOME', 'POTENTIAL_MATCH', DATE '2026-12-10', NULL),
        ('KYC-SCR-wei-lim-2026-12', 'SCREEN_SUBJECT_IS_PARTY', 'true', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_MATCHED_NAME', 'LIM, Wei Jie', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_LIST_TYPE', 'SANCTIONS', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_LIST_SOURCE', 'OFAC SDN', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_SCORE', '86', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_MATCHED_ON', 'Name', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_MATCHED_ON', 'Nationality', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_DETAILS', 'Designated December 2026. Born 1981. Nationality Singapore. Director of a shipping agent named in the designation.', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_LIST_BORN', '1981', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_LIST_NATIONALITY', 'SG', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_LIST_RESIDENCE', 'MY', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_LIST_OTHER_NAMES', 'LIM Wei-Chieh', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_PROGRAMME', 'OFAC SDGT, shipping agent designation', DATE '2026-12-10', NULL),
        ('KYC-HIT-wei-lim-2026-12', 'SCRHIT_DISPOSITION', 'OPEN', DATE '2026-12-10', NULL);
    INSERT INTO t_rel VALUES
        ('KYC-SCR-wei-lim-2026-12', 'KYC-PARTY-wei-lim', 'SCREEN_SUBJECT_PARTY', DATE '2026-12-10'),
        ('KYC-HIT-wei-lim-2026-12', 'KYC-SCR-wei-lim-2026-12', 'SCRHIT_RESULT', DATE '2026-12-10');

    -- ---------- the open cases ----------
    FOR c IN SELECT i.*, me.id AS inv_id, me.entity_name AS inv_name, split_part(i.code, '-INV-', 2) AS short
             FROM t_inv i JOIN entity_instances.master_entities me ON me.client_id = v_client AND me.entity_code = i.code
             WHERE i.open_type IS NOT NULL ORDER BY i.code LOOP
        v_risk := kyc.assess_risk(c.inv_id, c.open_on, now());
        v_rating := v_risk ->> 'rating';
        v_code := 'KYC-CASE-' || c.short || '-' || to_char(c.open_on, 'YYYY-MM');
        INSERT INTO t_ent VALUES (v_code, 'KYC_CASE', c.inv_name || ' · KYC ' || to_char(c.open_on, 'Mon YYYY'),
                                  'Open KYC review of ' || c.inv_name || '.');
        INSERT INTO t_val
        SELECT v_code, a, x, c.open_on, NULL::date FROM (VALUES
            ('KYCCASE_TYPE', c.open_type), ('KYCCASE_TRIGGER', c.open_trigger), ('KYCCASE_STATUS', c.open_status),
            ('KYCCASE_DUE_LEVEL', v_policy.due_level_by_rating ->> v_rating),
            ('KYCCASE_OPENED_ON', c.open_on::text),
            ('KYCCASE_DUE_ON', (c.open_on + (v_policy.case_days ->> c.open_type)::int)::text),
            ('KYCCASE_RISK_SCORE', v_risk ->> 'score'), ('KYCCASE_RISK_PROPOSED', v_rating)
        ) AS v(a, x) WHERE x IS NOT NULL;
        INSERT INTO t_rel VALUES (v_code, c.code, 'KYCCASE_INVESTOR', c.open_on);

        v_n := 0;
        FOR q IN SELECT * FROM kyc.requirements_for(c.inv_id, v_policy.due_level_by_rating ->> v_rating, c.open_on, now()) ORDER BY rule_code, party_id LOOP
            v_n := v_n + 1;
            -- Half in, the rest outstanding; the new owner's papers all outstanding.
            v_status := CASE WHEN q.party_id IS NOT NULL AND kyc.value_of(q.party_id, 'KYCPARTY_VERIFIED', c.open_on, now()) = 'NOT_VERIFIED' THEN 'OUTSTANDING'
                             WHEN v_n % 2 = 0 THEN 'VERIFIED' WHEN v_n % 3 = 0 THEN 'RECEIVED' ELSE 'OUTSTANDING' END;
            v_received := c.open_on + 5;
            INSERT INTO t_ent VALUES (v_code || '-' || q.rule_code || COALESCE('-' || left(q.party_id::text, 8), ''), 'KYC_REQUIREMENT',
                (SELECT v.value_label FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
                  WHERE l.list_code = 'KYC_REQUIREMENT_TYPE' AND v.value_code = q.requirement_type)
                || COALESCE(' · ' || (SELECT entity_name FROM entity_instances.master_entities WHERE id = q.party_id), '') || ' · ' || c.inv_name,
                q.description);
            INSERT INTO t_val
            SELECT v_code || '-' || q.rule_code || COALESCE('-' || left(q.party_id::text, 8), ''), a, x, c.open_on + CASE WHEN a LIKE 'KYCREQ_RECEIVED%' OR a = 'KYCREQ_EXPIRES_ON' THEN 5 WHEN a LIKE 'KYCREQ_VERIFIED%' THEN 8 ELSE 0 END, NULL::date FROM (VALUES
                ('KYCREQ_TYPE', q.requirement_type), ('KYCREQ_STATUS', v_status), ('KYCREQ_RULE', q.rule_code),
                ('KYCREQ_REQUESTED_ON', c.open_on::text),
                ('KYCREQ_RECEIVED_ON', CASE WHEN v_status <> 'OUTSTANDING' THEN v_received::text END),
                ('KYCREQ_VERIFIED_ON', CASE WHEN v_status = 'VERIFIED' THEN (c.open_on + 8)::text END),
                ('KYCREQ_VERIFIED_BY', CASE WHEN v_status = 'VERIFIED' THEN 'Compliance analyst' END),
                ('KYCREQ_EXPIRES_ON', CASE WHEN v_status <> 'OUTSTANDING' AND q.validity_months IS NOT NULL THEN (v_received + make_interval(months => q.validity_months))::date::text END)
            ) AS v(a, x) WHERE x IS NOT NULL;
            INSERT INTO t_rel VALUES (v_code || '-' || q.rule_code || COALESCE('-' || left(q.party_id::text, 8), ''), v_code, 'KYCREQ_CASE', c.open_on);
            IF q.party_id IS NOT NULL THEN
                INSERT INTO t_rel SELECT v_code || '-' || q.rule_code || '-' || left(q.party_id::text, 8), me.entity_code, 'KYCREQ_PARTY', c.open_on
                FROM entity_instances.master_entities me WHERE me.id = q.party_id;
            END IF;
        END LOOP;
    END LOOP;

    -- Marlow's refresh rescreened Henry Marlow and found a new adverse media item, to be decided.
    INSERT INTO t_ent VALUES
        ('KYC-SCR-henry-marlow-2026', 'SCREENING_RESULT', 'Henry Marlow · World-Check · 09 Nov 2026', 'Rescreen of Henry Marlow for Marlow Family Office''s refresh.'),
        ('KYC-HIT-henry-marlow-2026', 'SCREENING_HIT', 'Henry Marlow · Adverse media · 2026', 'A potential adverse media match on Henry Marlow.');
    INSERT INTO t_val VALUES
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_PROVIDER', 'WORLD_CHECK', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_PROVIDER_REF', 'WC1-7FD20C9B41', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_LISTS', 'SANCTIONS', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_LISTS', 'PEP', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_LISTS', 'ADVERSE_MEDIA', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_RUN_AT', '2026-11-09T10:30:00Z', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_KIND', 'RESCREEN', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_NAME_USED', 'Henry Marlow', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_HIT_COUNT', '1', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_OUTCOME', 'POTENTIAL_MATCH', DATE '2026-11-09', NULL),
        ('KYC-SCR-henry-marlow-2026', 'SCREEN_SUBJECT_IS_PARTY', 'true', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_MATCHED_NAME', 'Henry Marlow', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_LIST_TYPE', 'ADVERSE_MEDIA', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_LIST_SOURCE', 'National newspaper, October 2026', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_SCORE', '92', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_MATCHED_ON', 'Name', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_DETAILS', 'Named as a director of a company under investigation for a failed government contract, 2017.', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_LIST_NATIONALITY', 'GB', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_PROGRAMME', 'Article on a failed government contract, October 2026', DATE '2026-11-09', NULL),
        ('KYC-HIT-henry-marlow-2026', 'SCRHIT_DISPOSITION', 'OPEN', DATE '2026-11-09', NULL);
    INSERT INTO t_rel VALUES
        ('KYC-SCR-henry-marlow-2026', 'KYC-PARTY-henry-marlow', 'SCREEN_SUBJECT_PARTY', DATE '2026-11-09'),
        ('KYC-SCR-henry-marlow-2026', 'KYC-CASE-marlow-2026-11', 'SCREEN_CASE', DATE '2026-11-09'),
        ('KYC-HIT-henry-marlow-2026', 'KYC-SCR-henry-marlow-2026', 'SCRHIT_RESULT', DATE '2026-11-09');

    -- ---------- Pioneer OC: Overseas Feeder's administrator report ----------
    FOR c IN SELECT DISTINCT inv.entity_code AS code, inv.entity_name AS inv_name, split_part(inv.entity_code, '-INV-', 2) AS short
             FROM entity_instances.master_entities f
             JOIN entity_instances.entity_relationships cf ON cf.child_entity_id = f.id AND cf.relationship_code = 'COMMITMENT_FUND' AND cf.system_to > now()
             JOIN entity_instances.entity_relationships ci ON ci.parent_entity_id = cf.parent_entity_id AND ci.relationship_code = 'COMMITMENT_INVESTOR' AND ci.system_to > now()
             JOIN entity_instances.master_entities inv ON inv.id = ci.child_entity_id
             WHERE f.client_id = v_client AND f.entity_code = 'HALY-FUND-POC-OVS' LOOP
        v_code := 'KYC-CASE-' || c.short || '-POCOVS-2026';
        INSERT INTO t_ent VALUES (v_code, 'KYC_CASE', c.inv_name || ' · Administrator report · Q3 2026',
                                  'The administrator''s KYC result for ' || c.inv_name || ' in Pioneer OC: Overseas Feeder.');
        INSERT INTO t_val
        SELECT v_code, a, x, DATE '2026-10-15', NULL::date FROM (VALUES
            ('KYCCASE_TYPE', 'ADMINISTRATOR_REPORT'), ('KYCCASE_STATUS', 'APPROVED'), ('KYCCASE_DUE_LEVEL', 'STANDARD'),
            ('KYCCASE_OPENED_ON', '2026-10-08'), ('KYCCASE_DUE_ON', '2026-10-22'),
            ('KYCCASE_RISK_APPROVED', 'LOW'), ('KYCCASE_DECIDED_ON', '2026-10-15'), ('KYCCASE_DECIDED_BY', 'Compliance officer'),
            ('KYCCASE_DECISION_NOTE', 'Administrator reports KYC complete, rating Low, next review October 2029. No differences found.')
        ) AS v(a, x);
        INSERT INTO t_rel VALUES (v_code, c.code, 'KYCCASE_INVESTOR', DATE '2026-10-08'), (v_code, 'HALY-FUND-POC-OVS', 'KYCCASE_FUND', DATE '2026-10-08');
    END LOOP;

    -- ---------- an AML alert ----------
    INSERT INTO t_ent VALUES ('KYC-AML-sterling-2026-11', 'AML_ALERT', 'Sterling Wealth Platform · Third-party payment · Nov 2026',
                              'A capital call paid from an account not in Sterling Wealth Platform''s name.');
    INSERT INTO t_val VALUES
        ('KYC-AML-sterling-2026-11', 'AMLALERT_TYPE', 'THIRD_PARTY_PAYMENT', DATE '2026-11-26', NULL),
        ('KYC-AML-sterling-2026-11', 'AMLALERT_RAISED_ON', '2026-11-26', DATE '2026-11-26', NULL),
        ('KYC-AML-sterling-2026-11', 'AMLALERT_AMOUNT', '2400000', DATE '2026-11-26', NULL),
        ('KYC-AML-sterling-2026-11', 'AMLALERT_DETAIL', 'The November capital call was paid from an account held by Sterling Advisory Services LLC, not by Sterling Wealth Platform.', DATE '2026-11-26', NULL),
        ('KYC-AML-sterling-2026-11', 'AMLALERT_STATUS', 'OPEN', DATE '2026-11-26', NULL);
    INSERT INTO t_rel VALUES ('KYC-AML-sterling-2026-11', 'HSCF2-INV-sterling', 'AMLALERT_INVESTOR', DATE '2026-11-26');

    PERFORM pg_temp.kyc_sample_flush(v_client, v_src);
END $$;

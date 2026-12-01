-- How being responsible for a record, or following it "with the records under
-- it", reaches other records.
--
-- Until now ops.responsibility_lineage treated the stored parent of a link as
-- the record above. The stored sides do not mean that. A position is stored as
-- the parent of its fund (POSITION_FUND), so the walk ran the wrong way: being
-- responsible for a fund covered nothing under it, and a review of a fund was
-- routed to whoever was responsible for one of its positions. Some types are
-- also stored both ways round (POSITION_FUND, POSITION_SECURITY,
-- SECURITY_ISSUER), so no stored side can be trusted on its own.
--
-- Each relationship type now says which way coverage flows through it, in
-- relationship_types.coverage_from_side, read the way template_from_side is
-- read: when the two entity types differ, the side names the entity type whose
-- records cover the other end, whichever way a link is stored. When both ends
-- are the same entity type, the stored side decides. NULL: coverage does not
-- cross the link.
--
-- Coverage flows from parent to child. An issuer is the parent of its
-- securities; a security and a fund are both parents of a position. So a
-- fund covers its positions, a security covers the positions that hold it,
-- and an issuer covers its securities and, through them, those positions. A
-- record another depends on is its parent: an investor of its capital
-- accounts, a custodian of its accounts, a deal of its seats.
--
-- Two ways a record is in a person's universe:
--   COVERED   it is, or is under, a record they follow or are responsible for.
--   UPSTREAM  it is a parent of a covered record: the security and issuer of a
--             fund's position. Its data shapes theirs, so its gaps are their
--             business, but it is not theirs to own. A security two funds hold
--             is upstream of both stewards.
-- Review routing uses only coverage: a review of a security goes to whoever
-- covers the security (named on it, on its issuer, or on its domain), not to
-- every fund that holds it.
--
-- What this changes:
--   * ops.responsibility_lineage takes the record's entity type, and can walk
--     either way: to the records that cover a record (its parents, for routing
--     and in_universe), or to the records a record covers (its children).
--   * ops.responsible_people passes the entity type. Its logic is unchanged.
--   * ops.in_universe passes the entity type, and also counts a record that is
--     upstream of one the person covers.
--   * public.universe_records lists the caller's universe as a set: each
--     record, covered or upstream, why it is there, and which followed or
--     assigned record it was reached from. Responsibilities can be narrowed to
--     one activity.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- Which way coverage flows through a relationship type
-- ---------------------------------------------------------------------------

ALTER TABLE metadata_register.relationship_types
    ADD COLUMN IF NOT EXISTS coverage_from_side VARCHAR(10);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'relationship_types_coverage_from_side_check'
          AND conrelid = 'metadata_register.relationship_types'::regclass
    ) THEN
        ALTER TABLE metadata_register.relationship_types
            ADD CONSTRAINT relationship_types_coverage_from_side_check
            CHECK (coverage_from_side IS NULL OR coverage_from_side IN ('PARENT', 'CHILD'));
    END IF;
END;
$$;

COMMENT ON COLUMN metadata_register.relationship_types.coverage_from_side IS
    'The side whose record''s coverage (a responsibility or a follow with the records under it) reaches the record on the other side. When the two entity types differ, it names the entity type, whichever way a link is stored. NULL: coverage does not cross this link.';

-- The types defined so far, by the entity type that is the parent: the one
-- that covers the other end.
-- A type whose two ends are the same entity type is set by its stored side.
-- Only types that exist are touched.
UPDATE metadata_register.relationship_types AS t
SET coverage_from_side = CASE
        WHEN v.same_side IS NOT NULL THEN v.same_side
        WHEN upper(t.parent_domain_code) = v.covering THEN 'PARENT'
        WHEN upper(t.child_domain_code) = v.covering THEN 'CHILD'
    END
FROM (VALUES
    -- A fund covers what is held in it, kept for it, and reported on it.
    ('ACCOUNT_FUND', 'FUND', NULL), ('ACTIVITY_FUND', 'FUND', NULL), ('ADJUSTMENT_FUND', 'FUND', NULL),
    ('CAPACCT_FUND', 'FUND', NULL), ('CLOSE_FUND', 'FUND', NULL), ('COMMITMENT_FUND', 'FUND', NULL),
    ('DEAL_FUND', 'FUND', NULL), ('EVIDENCE_FUND', 'FUND', NULL), ('FACILITY_FUND', 'FUND', NULL),
    ('FORECAST_FUND', 'FUND', NULL), ('FUND_BANK_ACCOUNT', 'FUND', NULL), ('FUND_CASH_RULE', 'FUND', NULL),
    ('FUND_CLO_ACCOUNT', 'FUND', NULL), ('FUND_CLO_NOTE_CLASS', 'FUND', NULL), ('FUND_CLO_TRANSACTION', 'FUND', NULL),
    ('FUNDING_FUND', 'FUND', NULL), ('FXT_FUND', 'FUND', NULL), ('OCIO_TARGET_FUND', 'FUND', NULL),
    ('ORDER_FUND', 'FUND', NULL), ('PLAN_FUND', 'FUND', NULL), ('POSITION_FUND', 'FUND', NULL),
    ('SEAT_FUND', 'FUND', NULL), ('STATEMENT_FUND', 'FUND', NULL), ('TB_LINE_FUND', 'FUND', NULL),
    -- A parent fund covers the funds under it; a parent issuer its subsidiaries.
    ('FUND_PARENT', NULL, 'PARENT'), ('ISSUER_PARENT', NULL, 'PARENT'),
    -- A security is a parent of the positions that hold it; a tranche of the positions in it.
    ('POSITION_SECURITY', 'SECURITY', NULL), ('SECURITY_POSITION', 'SECURITY', NULL),
    ('POSITION_TRANCHE', 'DEAL_TRANCHE', NULL),
    -- A position covers its cash flows, rolls and valuations.
    ('POSITION_CASHFLOW', 'POSITION', NULL), ('ROLL_POSITION', 'POSITION', NULL), ('VALUATION_POSITION', 'POSITION', NULL),
    -- An issuer is the parent of its securities, deals, financial periods and statements.
    ('SECURITY_ISSUER', 'ISSUER', NULL), ('ISSUER_SECURITY', 'ISSUER', NULL), ('DEAL_ISSUER', 'ISSUER', NULL),
    ('PERIOD_ISSUER', 'ISSUER', NULL), ('STATEMENT_ISSUER', 'ISSUER', NULL),
    -- A security covers its own schedules and prices, and the orders in it.
    ('SECURITY_AMORTIZATION', 'SECURITY', NULL), ('SECURITY_CALL', 'SECURITY', NULL),
    ('SECURITY_CONTRACT', 'SECURITY', NULL), ('SECURITY_FACTOR', 'SECURITY', NULL), ('SECURITY_PRICE', 'SECURITY', NULL),
    ('ORDER_SECURITY', 'SECURITY', NULL),
    -- A deal covers its parts, its seats, and the securities it creates. A sponsor is a parent of its deals.
    ('APPROVAL_DEAL', 'DEAL', NULL), ('CAPITAL_ITEM_DEAL', 'DEAL', NULL), ('CONDITION_DEAL', 'DEAL', NULL),
    ('COVENANT_DEAL', 'DEAL', NULL), ('DOC_DEAL', 'DEAL', NULL), ('DRAW_DEAL', 'DEAL', NULL),
    ('EQUIPMENT_LEASE_DEAL', 'DEAL', NULL), ('FUNDING_DEAL', 'DEAL', NULL), ('MEMO_POINT_DEAL', 'DEAL', NULL),
    ('OPEN_ITEM_DEAL', 'DEAL', NULL), ('RECEIVABLE_POOL_DEAL', 'DEAL', NULL), ('REPORT_DEAL', 'DEAL', NULL),
    ('TRANCHE_DEAL', 'DEAL', NULL), ('SEAT_DEAL', 'DEAL', NULL), ('DEAL_SECURITY', 'DEAL', NULL),
    ('Deal_Security', 'DEAL', NULL), ('DEAL_SPONSOR', 'SPONSOR', NULL),
    ('COMPONENT_COVENANT', 'DEAL_COVENANT', NULL),
    -- A tranche covers its draws, the orders for it, and the security it becomes.
    ('DRAW_TRANCHE', 'DEAL_TRANCHE', NULL), ('ORDER_TRANCHE', 'DEAL_TRANCHE', NULL), ('TRANCHE_SECURITY', 'DEAL_TRANCHE', NULL),
    -- Syndication: a seat covers its orders; a lender is a parent of its seats.
    ('ORDER_SEAT', 'SYNDICATE_SEAT', NULL), ('SEAT_LENDER', 'LENDER', NULL),
    -- Trading: an order covers its trades; its account and counterparty are its parents.
    ('TRADE_ORDER', 'ORDER', NULL), ('ORDER_ACCOUNT', 'ACCOUNT', NULL), ('ORDER_COUNTERPARTY', 'COUNTERPARTY', NULL),
    -- Accounts and cash.
    ('ACCOUNT_CUSTODIAN', 'CUSTODIAN', NULL), ('ACCOUNT_BANK_TXN', 'BANK_ACCOUNT', NULL),
    ('MATCH_BANK_TXN', 'BANK_TRANSACTION', NULL), ('MATCH_CASHFLOW', 'CASH_FLOW', NULL),
    -- Investors: an investor is the parent of its capital accounts and commitments.
    ('CAPACCT_INVESTOR', 'INVESTOR', NULL), ('COMMITMENT_INVESTOR', 'INVESTOR', NULL),
    -- Closes, statements and curves cover their parts.
    ('DISPOSITION_CLOSE', 'FUND_CLOSE', NULL), ('ROLL_STATEMENT', 'NAV_STATEMENT', NULL),
    ('CURVE_FORWARD_RATE', 'FORWARD_CURVE', NULL)
) AS v (relationship_code, covering, same_side)
WHERE t.relationship_code = v.relationship_code
  AND t.coverage_from_side IS NULL;

-- ---------------------------------------------------------------------------
-- The walk
-- ---------------------------------------------------------------------------

-- The signature changes (the entity type, and a direction), so the old one goes.
DROP FUNCTION IF EXISTS ops.responsibility_lineage(UUID);

-- Records and the records linked to them through coverage, with each record's
-- entity type and the starting record it was reached from, nearest first.
--   p_reach FALSE: the records whose coverage reaches each start (its parents:
--                  who covers it).
--   p_reach TRUE:  the records each start's coverage reaches (its children:
--                  what it covers).
-- p_entity_ids and p_domain_codes are read in step: a record and its entity
-- type. The entity type of each record reached is the other end of the
-- relationship type, so links stored either way round are read the same.
-- Eight steps at most. Many starts are walked in one pass.
CREATE OR REPLACE FUNCTION ops.responsibility_lineage(p_entity_ids UUID[], p_domain_codes TEXT[], p_reach BOOLEAN DEFAULT FALSE)
RETURNS TABLE (start_id UUID, entity_id UUID, domain_code TEXT, depth INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = entity_instances, metadata_register, pg_temp
AS $$
    WITH RECURSIVE flows AS (
        SELECT t.relationship_code,
               t.coverage_from_side AS from_side,
               upper(t.parent_domain_code) = upper(t.child_domain_code) AS same_type,
               upper(CASE t.coverage_from_side WHEN 'PARENT' THEN t.parent_domain_code ELSE t.child_domain_code END) AS covering,
               upper(CASE t.coverage_from_side WHEN 'PARENT' THEN t.child_domain_code ELSE t.parent_domain_code END) AS covered
        FROM metadata_register.relationship_types AS t
        WHERE t.coverage_from_side IS NOT NULL
          AND t.parent_domain_code IS NOT NULL
          AND t.child_domain_code IS NOT NULL
    ),
    walk AS (
        SELECT s.id AS start_id, s.id AS entity_id, upper(btrim(s.dom)) AS domain_code, 0 AS depth
        FROM unnest(COALESCE(p_entity_ids, '{}'), COALESCE(p_domain_codes, '{}')) AS s (id, dom)
        WHERE s.id IS NOT NULL AND btrim(COALESCE(s.dom, '')) <> ''
        UNION
        SELECT w.start_id, n.entity_id, n.domain_code, w.depth + 1
        FROM walk AS w
        CROSS JOIN LATERAL (
            -- The record is on the stored parent side.
            SELECT er.child_entity_id AS entity_id,
                   CASE WHEN p_reach THEN f.covered ELSE f.covering END AS domain_code
            FROM entity_instances.entity_relationships AS er
            JOIN flows AS f ON f.relationship_code = er.relationship_code
            WHERE er.parent_entity_id = w.entity_id
              AND er.valid_to = '9999-12-31'
              AND er.system_to = '9999-12-31 23:59:59'
              AND CASE
                    WHEN f.same_type THEN f.from_side = CASE WHEN p_reach THEN 'PARENT' ELSE 'CHILD' END
                    ELSE w.domain_code = CASE WHEN p_reach THEN f.covering ELSE f.covered END
                  END
            UNION ALL
            -- The record is on the stored child side.
            SELECT er.parent_entity_id,
                   CASE WHEN p_reach THEN f.covered ELSE f.covering END
            FROM entity_instances.entity_relationships AS er
            JOIN flows AS f ON f.relationship_code = er.relationship_code
            WHERE er.child_entity_id = w.entity_id
              AND er.valid_to = '9999-12-31'
              AND er.system_to = '9999-12-31 23:59:59'
              AND CASE
                    WHEN f.same_type THEN f.from_side = CASE WHEN p_reach THEN 'CHILD' ELSE 'PARENT' END
                    ELSE w.domain_code = CASE WHEN p_reach THEN f.covering ELSE f.covered END
                  END
        ) AS n
        WHERE w.depth < 8
    )
    SELECT walk.start_id, walk.entity_id, walk.domain_code, MIN(walk.depth)::integer
    FROM walk
    GROUP BY walk.start_id, walk.entity_id, walk.domain_code;
$$;

-- The same walk from one record.
CREATE OR REPLACE FUNCTION ops.responsibility_lineage(p_entity_id UUID, p_domain_code TEXT, p_reach BOOLEAN DEFAULT FALSE)
RETURNS TABLE (entity_id UUID, domain_code TEXT, depth INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT l.entity_id, l.domain_code, l.depth
    FROM ops.responsibility_lineage(ARRAY[p_entity_id], ARRAY[p_domain_code], p_reach) AS l;
$$;

-- ---------------------------------------------------------------------------
-- The readers of the walk, with the entity type passed in
-- ---------------------------------------------------------------------------

-- As in 20261118220000_universe.sql, with the record's entity type passed to
-- the walk, and one more way in: the record is upstream of (a parent of) a
-- record the person covers through a followed or assigned record.
CREATE OR REPLACE FUNCTION ops.in_universe(p_user_id UUID, p_client_id UUID, p_entity_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, entity_instances, pg_temp
AS $$
    SELECT p_user_id IS NOT NULL AND p_entity_id IS NOT NULL AND EXISTS (
        SELECT 1
        FROM entity_instances.master_entities AS me
        WHERE me.id = p_entity_id AND me.client_id = p_client_id
          AND (
              EXISTS (
                  SELECT 1
                  FROM ops.responsibility_lineage(me.id, me.domain_code) AS l
                  WHERE EXISTS (
                      SELECT 1 FROM ops.assistant_follows AS f
                      WHERE f.user_id = p_user_id AND f.client_id = p_client_id
                        AND f.subject_type = 'ENTITY' AND f.subject_id = l.entity_id
                        AND (l.depth = 0 OR f.include_children)
                  ) OR EXISTS (
                      SELECT 1 FROM ops.responsibilities AS r
                      WHERE r.client_id = p_client_id AND r.subject_type = 'ENTITY' AND r.entity_id = l.entity_id
                        AND (l.depth = 0 OR r.include_children)
                        AND ops.responsibility_held_by(p_client_id, p_user_id, r.user_id, r.role_code)
                  )
              )
              OR EXISTS (
                  SELECT 1 FROM ops.responsibilities AS r
                  WHERE r.client_id = p_client_id AND r.subject_type = 'DOMAIN' AND upper(r.domain_code) = upper(me.domain_code)
                    AND ops.responsibility_held_by(p_client_id, p_user_id, r.user_id, r.role_code)
              )
              -- Upstream: one of the record's children is covered by the person.
              OR EXISTS (
                  WITH roots AS (
                      SELECT f.subject_id AS entity_id, f.include_children
                      FROM ops.assistant_follows AS f
                      WHERE f.user_id = p_user_id AND f.client_id = p_client_id AND f.subject_type = 'ENTITY'
                      UNION
                      SELECT r.entity_id, r.include_children
                      FROM ops.responsibilities AS r
                      WHERE r.client_id = p_client_id AND r.subject_type = 'ENTITY'
                        AND ops.responsibility_held_by(p_client_id, p_user_id, r.user_id, r.role_code)
                  ),
                  covered AS (
                      SELECT c.entity_id
                      FROM roots AS x
                      JOIN entity_instances.master_entities AS rm ON rm.id = x.entity_id AND rm.client_id = p_client_id
                      CROSS JOIN LATERAL ops.responsibility_lineage(rm.id, rm.domain_code, TRUE) AS c
                      WHERE c.depth = 0 OR x.include_children
                  )
                  SELECT 1
                  FROM ops.responsibility_lineage(me.id, me.domain_code, TRUE) AS d
                  WHERE d.depth > 0 AND d.entity_id IN (SELECT covered.entity_id FROM covered)
              )
          )
    );
$$;

-- As in 20261118200000_responsibilities.sql, with the record's entity type passed to the walk.
CREATE OR REPLACE FUNCTION ops.responsible_people(
    p_client_id UUID,
    p_entity_ids UUID[],
    p_domain_codes TEXT[] DEFAULT '{}',
    p_activity TEXT DEFAULT NULL
) RETURNS TABLE (user_id UUID, is_backup BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, entity_instances, pg_temp
AS $$
    WITH subjects AS (
        SELECT me.id AS entity_id, me.domain_code
        FROM entity_instances.master_entities AS me
        WHERE me.id = ANY (COALESCE(p_entity_ids, '{}')) AND me.client_id = p_client_id
    ),
    candidates AS (
        -- On the record or a record whose coverage reaches it.
        SELECT s.entity_id::text AS subject, l.depth AS distance, r.user_id, r.role_code, r.is_backup
        FROM subjects AS s
        CROSS JOIN LATERAL ops.responsibility_lineage(s.entity_id, s.domain_code) AS l
        JOIN ops.responsibilities AS r
          ON r.client_id = p_client_id AND r.subject_type = 'ENTITY' AND r.entity_id = l.entity_id
         AND (l.depth = 0 OR r.include_children)
        WHERE p_activity IS NULL OR r.activity_code IS NULL OR r.activity_code = p_activity
        UNION ALL
        -- On the record's domain.
        SELECT s.entity_id::text, 1000, r.user_id, r.role_code, r.is_backup
        FROM subjects AS s
        JOIN ops.responsibilities AS r
          ON r.client_id = p_client_id AND r.subject_type = 'DOMAIN' AND r.domain_code = s.domain_code
        WHERE p_activity IS NULL OR r.activity_code IS NULL OR r.activity_code = p_activity
        UNION ALL
        -- On a domain named directly.
        SELECT 'domain:' || d.code, 1000, r.user_id, r.role_code, r.is_backup
        FROM (SELECT DISTINCT upper(btrim(x)) AS code FROM unnest(COALESCE(p_domain_codes, '{}')) AS x WHERE btrim(COALESCE(x, '')) <> '') AS d
        JOIN ops.responsibilities AS r
          ON r.client_id = p_client_id AND r.subject_type = 'DOMAIN' AND upper(r.domain_code) = d.code
        WHERE p_activity IS NULL OR r.activity_code IS NULL OR r.activity_code = p_activity
    ),
    nearest AS (
        SELECT c.*
        FROM candidates AS c
        JOIN (SELECT subject, MIN(distance) AS distance FROM candidates GROUP BY subject) AS m
          ON m.subject = c.subject AND m.distance = c.distance
    )
    SELECT h.user_id, bool_and(n.is_backup)
    FROM nearest AS n
    CROSS JOIN LATERAL ops.responsibility_holders(p_client_id, n.user_id, n.role_code) AS h(user_id)
    WHERE NOT EXISTS (SELECT 1 FROM ops.workflow_service_accounts AS sa WHERE sa.user_id = h.user_id)
    GROUP BY h.user_id;
$$;

-- ---------------------------------------------------------------------------
-- The universe as a set
-- ---------------------------------------------------------------------------

-- The caller's universe in the client they are working in, one row per record:
--   relation        COVERED when it is, or is under, a followed or assigned
--                   record; UPSTREAM when it is a parent of a covered record
--                   (the security and issuer of a fund's position);
--   reason          RESPONSIBLE when an assignment reaches it, else FOLLOW;
--   root_entity_id  the assigned or followed record it was reached from;
--   via_entity_id   for UPSTREAM, the covered record it is a parent of;
--   depth           steps from the root for COVERED, steps above the covered
--                   record for UPSTREAM (0: the record itself).
-- A record that is both is COVERED. Assignments come before follows, then the
-- nearest.
-- A domain the caller is responsible for is one row with reason
-- RESPONSIBLE_DOMAIN, its domain_code, and no record: every record of that
-- type is in the universe, and a reader narrows by type rather than by list.
-- p_activity narrows assignments to those for that activity or for every
-- activity. Follows are kept whatever the activity. Records the caller cannot
-- read are left out.
CREATE OR REPLACE FUNCTION public.universe_records(p_activity TEXT DEFAULT NULL)
RETURNS TABLE (entity_id UUID, domain_code TEXT, relation TEXT, reason TEXT, root_entity_id UUID, via_entity_id UUID, depth INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    WITH client AS (
        SELECT ops.home_client() AS id
    ),
    roots AS (
        SELECT (hf ->> 'subject_id')::uuid AS entity_id, hf ->> 'domain_code' AS domain_code,
               'FOLLOW' AS reason, f.include_children
        FROM public.home_follows() AS hf
        JOIN ops.assistant_follows AS f ON f.id = (hf ->> 'id')::uuid
        WHERE hf ->> 'subject_type' = 'ENTITY' AND hf ->> 'domain_code' IS NOT NULL
        UNION ALL
        SELECT r.entity_id, ops.responsibility_view(r) ->> 'entity_domain_code', 'RESPONSIBLE', r.include_children
        FROM ops.responsibilities AS r
        JOIN client AS c ON c.id = r.client_id
        WHERE r.subject_type = 'ENTITY'
          AND ops.responsibility_held_by(c.id, auth.uid(), r.user_id, r.role_code)
          AND (p_activity IS NULL OR r.activity_code IS NULL OR upper(r.activity_code) = upper(btrim(p_activity)))
    ),
    covered AS (
        SELECT l.entity_id, l.domain_code, ro.reason, ro.entity_id AS root_entity_id, l.depth
        FROM roots AS ro
        CROSS JOIN LATERAL ops.responsibility_lineage(ro.entity_id, ro.domain_code, TRUE) AS l
        WHERE l.depth = 0 OR ro.include_children
    ),
    covered_once AS (
        SELECT DISTINCT ON (c.entity_id) c.*
        FROM covered AS c
        ORDER BY c.entity_id, (c.reason = 'RESPONSIBLE') DESC, c.depth, c.root_entity_id
    ),
    covered_starts AS (
        SELECT array_agg(c.entity_id ORDER BY c.entity_id) AS ids, array_agg(c.domain_code ORDER BY c.entity_id) AS domains
        FROM covered_once AS c
    ),
    upstream AS (
        SELECT u.entity_id, u.domain_code, c.reason, c.root_entity_id, c.entity_id AS via_entity_id, u.depth
        FROM covered_starts AS s
        CROSS JOIN LATERAL ops.responsibility_lineage(s.ids, s.domains, FALSE) AS u
        JOIN covered_once AS c ON c.entity_id = u.start_id
        WHERE u.depth > 0
          AND NOT EXISTS (SELECT 1 FROM covered_once AS k WHERE k.entity_id = u.entity_id)
    ),
    upstream_once AS (
        SELECT DISTINCT ON (x.entity_id) x.*
        FROM upstream AS x
        ORDER BY x.entity_id, (x.reason = 'RESPONSIBLE') DESC, x.depth, x.root_entity_id, x.via_entity_id
    ),
    readable AS (
        SELECT tenancy.readable_entity_ids() AS id
    )
    SELECT c.entity_id, c.domain_code, 'COVERED', c.reason, c.root_entity_id, NULL::uuid, c.depth
    FROM covered_once AS c
    WHERE c.entity_id IN (SELECT readable.id FROM readable)
    UNION ALL
    SELECT u.entity_id, u.domain_code, 'UPSTREAM', u.reason, u.root_entity_id, u.via_entity_id, u.depth
    FROM upstream_once AS u
    WHERE u.entity_id IN (SELECT readable.id FROM readable)
    UNION ALL
    SELECT DISTINCT NULL::uuid, upper(r.domain_code), 'COVERED', 'RESPONSIBLE_DOMAIN', NULL::uuid, NULL::uuid, 0
    FROM ops.responsibilities AS r
    JOIN client AS c ON c.id = r.client_id
    WHERE r.subject_type = 'DOMAIN'
      AND ops.responsibility_held_by(c.id, auth.uid(), r.user_id, r.role_code)
      AND (p_activity IS NULL OR r.activity_code IS NULL OR upper(r.activity_code) = upper(btrim(p_activity)));
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION ops.responsibility_lineage(UUID[], TEXT[], BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.responsibility_lineage(UUID, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.in_universe(UUID, UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.responsible_people(UUID, UUID[], TEXT[], TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.universe_records(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.universe_records(TEXT) TO authenticated;

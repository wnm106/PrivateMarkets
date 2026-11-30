-- Scored position rules that measure an attribute a buy does not fill.
--
-- A pro forma buy, and the probe capacity adds to a fund's book, is a position
-- built by compliance.materialize_proforma_legs. It carries FUNDED_PAR_AMOUNT
-- (or UNFUNDED_COMMITMENT_AMOUNT for an unfunded buy), MARKET_VALUE, and each
-- POSITION attribute whose attribute_register.metadata sets proforma_amount
-- (supabase/migrations/20261201110000_buy_amount_attributes.sql). A rule whose
-- numerator, or whose denominator summed over the book, reads any other
-- attribute off positions sees the buy as zero: the pro forma misses it and
-- capacity calls the fund uncapped on that rule.
--
-- A rule is scored when it is active (or tagged deal_surface) and a threshold
-- row applies it to a fund, as in compliance.deal_score_plans. Its version in
-- force today is read. Composite rules (metadata logic composite_ratio) read
-- terms along their own paths and are not checked here.
--
-- problem:
--   not-filled         a POSITION attribute a buy leaves empty
--   not-on-positions   an attribute of another record type, read off
--                      positions, so neither the book nor a buy carries it
--
-- npm run guard:db fails on a row not listed in proforma-coverage.json.
WITH scored AS (
    SELECT r.id, r.rule_code, r.client_id
    FROM compliance.rules r
    WHERE (r.is_active OR COALESCE((r.metadata->>'deal_surface')::BOOLEAN, FALSE))
      AND EXISTS (SELECT 1 FROM compliance.rule_thresholds t WHERE t.rule_id = r.id AND t.applies)
),
versions AS (
    SELECT s.rule_code, s.client_id, v.*
    FROM scored s
    CROSS JOIN LATERAL compliance.resolve_rule_version(s.id, CURRENT_DATE, now()) v
    WHERE v.id IS NOT NULL
      AND v.base_domain_code = 'POSITION'
      AND COALESCE(v.metadata->>'logic', '') <> 'composite_ratio'
),
measured AS (
    SELECT rule_code, client_id, 'numerator' AS side, numerator_attribute_code AS attribute_code
    FROM versions
    WHERE numerator_attribute_code IS NOT NULL
    UNION
    SELECT rule_code, client_id, 'denominator', denominator_attribute_code
    FROM versions
    WHERE denominator_attribute_code IS NOT NULL
      AND COALESCE(denominator_source, 'BASE') = 'BASE'
      AND COALESCE(denominator_aggregation, 'SUM') <> 'VALUE'
),
registered AS (
    SELECT m.*, a.domain_code, a.metadata
    FROM measured m
    LEFT JOIN LATERAL (
        SELECT ar.domain_code, ar.metadata
        FROM metadata_register.attribute_register ar
        WHERE ar.attribute_code = m.attribute_code
          AND (ar.client_id IS NULL OR ar.client_id = m.client_id)
        ORDER BY (ar.domain_code = 'POSITION') DESC, ar.client_id NULLS LAST
        LIMIT 1
    ) a ON TRUE
)
SELECT g.rule_code,
       c.client_code,
       g.side,
       g.attribute_code,
       CASE WHEN g.domain_code = 'POSITION' THEN 'not-filled' ELSE 'not-on-positions' END AS problem
FROM registered g
LEFT JOIN tenancy.clients c ON c.id = g.client_id
WHERE g.attribute_code NOT IN ('FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT', 'MARKET_VALUE')
  AND NOT COALESCE(g.domain_code = 'POSITION'
           AND (g.metadata->>'proforma_amount' = 'true' OR jsonb_typeof(g.metadata->'proforma_amount') = 'object'), FALSE)
ORDER BY g.rule_code, g.side;

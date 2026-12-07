-- A capital structure hangs off a statement period, and a tranche off its structure.
--
-- The relationships say so: CAPSTRUCT_STATEMENT is many CAPITAL_STRUCTURE to one
-- STATEMENT_PERIOD, and CAPSTACK_TRANCHE_STRUCTURE is many CAPITAL_STACK_TRANCHE to
-- one CAPITAL_STRUCTURE. The first migration put the capital structure in the Deals
-- band and parented it to ISSUER. The Domains tree nests a type under its parent only
-- within the same band (apps/web/lib/domain-nav.ts), so the capital structure landed
-- at the root of Deals and the tranche under it, never under the statement period.
--
-- Move both to the statement period's band, under the parent the relationships give:
--   STATEMENT_PERIOD > CAPITAL_STRUCTURE > CAPITAL_STACK_TRANCHE

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    parent_domain_code = v.parent,
    updated_at = NOW()
FROM metadata_register.domain_groups g,
     (VALUES
        ('CAPITAL_STRUCTURE', 'STATEMENT_PERIOD'),
        ('CAPITAL_STACK_TRANCHE', 'CAPITAL_STRUCTURE')
     ) AS v(code, parent)
WHERE g.group_code = 'SECURITIES'
  AND dt.client_id IS NULL
  AND dt.domain_code = v.code;

-- The source a saved model valuation is written as (Valuation tab on the loan, bond and fund
-- interest surfaces; packages/graphql/src/lib/security-valuation-save.ts).
--
-- A source of its own, so a model value never replaces what a pricing source or the administrator
-- sent. Its place in the registry order is after every vendor and internal feed (rank 80) and ahead
-- of nothing but calculated values: on its own it fills a mark no other source supplies. To have the
-- model win for a field, put it first in that template's or attribute's source sequence, or pin it
-- on a record (docs/SOURCE_PINS.md). golden_master.preference_decision reads all three.
--
-- No migration. Safe to run again.

INSERT INTO entity_instances.source_registry (source_code, source_name, source_type, feed_frequency, precedence_rank, is_active, is_protected, metadata)
VALUES ('VALUATION_MODEL', 'Valuation Model', 'INTERNAL', 'ON_DEMAND', 80, TRUE, TRUE, '{"color":"#0f766e"}'::jsonb)
ON CONFLICT (source_code) DO UPDATE SET source_name = EXCLUDED.source_name;

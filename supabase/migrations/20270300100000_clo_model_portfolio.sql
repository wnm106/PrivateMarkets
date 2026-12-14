-- CLO model portfolio: the planned portfolio a CLO builds toward while it warehouses.
--
-- A CLO fund gets one live model (CLO_MODEL, linked to the fund by MODEL_FUND). The model holds
-- targets (CLO_MODEL_TARGET): one per security the desk plans to buy, with the par it means to
-- hold and the price it expects to pay. A target is the intersection of a model and a security
-- (TARGET_MODEL, TARGET_SECURITY), the same pattern as DEAL_TRANCHE (deal and security).
--
-- Targets are their own records, not hypothetical positions, so accounting, exposure, capacity
-- and scheduled compliance runs never see a planned buy as a holding. The compliance engine
-- scores them only when asked, as pro forma legs (packages/graphql/src/lib/clo-model.ts).
--
-- Every reshape is an ordinary bi-temporal value change on a target: a new par, price or status,
-- valid from the date the desk works at and recorded when it was saved, with its reason
-- (TARGET_CHANGE_REASON). Reading the targets at a Known date gives the model exactly as it stood.
-- A baseline (CLO_MODEL_BASELINE) is a label on a knowledge timestamp, not a copy of the targets.
--
-- Fills are the CLO fund's booked positions, plus the positions of any fund linked to it as its
-- warehouse (CLO_WAREHOUSE_FUND), for a client that books the warehouse in a separate vehicle.
-- A fill counts toward the target for the same security.
--
-- Design: the "CLO warehouse model portfolio: design" doc. Read by the cloModel query.

-- ============================================================
-- 1. Record types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('CLO_MODEL', 'CLO Model Portfolio', 'The portfolio a CLO plans to build while it warehouses: its targets, target par and status'),
    ('CLO_MODEL_TARGET', 'CLO Model Target', 'One planned holding in a CLO model portfolio: a security with the par the desk means to hold and the price it expects to pay'),
    ('CLO_MODEL_BASELINE', 'CLO Model Baseline', 'A named point in a CLO model''s history, such as the model at warehouse open, read back at its knowledge time')
ON CONFLICT (domain_code) DO NOTHING;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = v.parent_code,
    is_core = FALSE,
    updated_at = NOW()
FROM (VALUES
    ('CLO_MODEL', 'FUNDS', 40, 'FUND'),
    ('CLO_MODEL_TARGET', 'FUNDS', 41, 'CLO_MODEL'),
    ('CLO_MODEL_BASELINE', 'FUNDS', 42, 'CLO_MODEL')
) AS v(domain_code, group_code, display_order, parent_code)
JOIN metadata_register.domain_groups g ON g.group_code = v.group_code
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Reference lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('CLO_MODEL_STATUS', 'CLO Model Status', 'CLO_MODEL', 'Where a CLO model portfolio is in its life'),
    ('CLO_TARGET_STATUS', 'CLO Model Target Status', 'CLO_MODEL_TARGET', 'Whether a target still counts in the model'),
    ('CLO_TARGET_CHANGE_REASON', 'CLO Model Change Reason', 'CLO_MODEL_TARGET', 'Why a target was added, resized, repriced or dropped')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CLO_MODEL_STATUS', 'DRAFT', 'Draft', 1),
    ('CLO_MODEL_STATUS', 'LIVE', 'Live', 2),
    ('CLO_MODEL_STATUS', 'CLOSED', 'Closed', 3),
    ('CLO_TARGET_STATUS', 'ACTIVE', 'Active', 1),
    ('CLO_TARGET_STATUS', 'DROPPED', 'Dropped', 2),
    ('CLO_TARGET_CHANGE_REASON', 'INITIAL', 'Initial model', 1),
    ('CLO_TARGET_CHANGE_REASON', 'FILLED', 'Filled', 2),
    ('CLO_TARGET_CHANGE_REASON', 'PRICE_MOVED', 'Price moved', 3),
    ('CLO_TARGET_CHANGE_REASON', 'SUBSTITUTION', 'Substitution', 4),
    ('CLO_TARGET_CHANGE_REASON', 'RATING_CHANGE', 'Rating change', 5),
    ('CLO_TARGET_CHANGE_REASON', 'RISK_VIEW', 'Risk view', 6),
    ('CLO_TARGET_CHANGE_REASON', 'REBALANCE', 'Rebalance', 7),
    ('CLO_TARGET_CHANGE_REASON', 'OTHER', 'Other', 8)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 3. Attributes
-- ============================================================

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       TRUE, 'BITEMPORAL'
FROM (VALUES
    -- Model
    ('MODEL_NAME', 'Model Name', 'STRING', 'What the desk calls this model portfolio', 'CLO_MODEL', NULL, 'Model', 1),
    ('MODEL_TARGET_PAR', 'Model Target Par', 'CURRENCY', 'Par the model is built to. Blank means the CLO''s target initial par (CLO_TARGET_INITIAL_PAR).', 'CLO_MODEL', NULL, 'Model', 2),
    ('MODEL_STATUS', 'Model Status', 'REFERENCE_LIST', 'Draft, live or closed', 'CLO_MODEL', 'CLO_MODEL_STATUS', 'Model', 3),
    ('MODEL_OPENED_DATE', 'Warehouse Open', 'DATE', 'The day the warehouse opened and the model started: the first point of its drift history', 'CLO_MODEL', NULL, 'Model', 4),
    ('MODEL_NOTE', 'Model Note', 'STRING', 'Context for the model', 'CLO_MODEL', NULL, 'Model', 5),
    -- Target
    ('TARGET_PAR', 'Target Par', 'CURRENCY', 'Par the desk means to hold of this security', 'CLO_MODEL_TARGET', NULL, 'Target', 1),
    ('TARGET_PRICE', 'Target Price', 'DECIMAL', 'Price the desk expects to pay, per 100 of par', 'CLO_MODEL_TARGET', NULL, 'Target', 2),
    ('TARGET_MAX_PRICE', 'Max Price', 'DECIMAL', 'Highest price the desk will pay, per 100 of par. Blank means no limit.', 'CLO_MODEL_TARGET', NULL, 'Target', 3),
    ('TARGET_STATUS', 'Target Status', 'REFERENCE_LIST', 'Active targets count in the model; dropped ones do not', 'CLO_MODEL_TARGET', 'CLO_TARGET_STATUS', 'Target', 4),
    ('TARGET_PRIORITY', 'Priority', 'INTEGER', 'Order the desk means to fill targets in, 1 first', 'CLO_MODEL_TARGET', NULL, 'Target', 5),
    ('TARGET_CHANGE_REASON', 'Change Reason', 'REFERENCE_LIST', 'Why the target was last added, resized, repriced or dropped', 'CLO_MODEL_TARGET', 'CLO_TARGET_CHANGE_REASON', 'Change', 1),
    ('TARGET_NOTE', 'Change Note', 'STRING', 'Context for the last change', 'CLO_MODEL_TARGET', NULL, 'Change', 2),
    -- Baseline
    ('BASELINE_LABEL', 'Baseline', 'STRING', 'Name of this point in the model''s history', 'CLO_MODEL_BASELINE', NULL, 'Baseline', 1),
    ('BASELINE_KNOWN_AT', 'Known At', 'TIMESTAMP', 'Knowledge time the baseline reads the targets at', 'CLO_MODEL_BASELINE', NULL, 'Baseline', 2),
    ('BASELINE_AS_OF', 'As Of', 'DATE', 'As Of date the baseline reads the targets at', 'CLO_MODEL_BASELINE', NULL, 'Baseline', 3)
) AS v(code, name, dtype, descr, dom, list, section, grp)
ON CONFLICT DO NOTHING;

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('CLO_MODEL_STANDARD', 'Standard CLO Model Portfolio', 'CLO_MODEL', 'A CLO''s model portfolio'),
    ('CLO_MODEL_TARGET_STANDARD', 'Standard CLO Model Target', 'CLO_MODEL_TARGET', 'One planned holding in a CLO model'),
    ('CLO_MODEL_BASELINE_STANDARD', 'Standard CLO Model Baseline', 'CLO_MODEL_BASELINE', 'A named point in a CLO model''s history')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, a.attribute_code IN ('TARGET_PAR'), 100, COALESCE(a.display_group, 0)
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register a
  ON a.domain_code = t.domain_code AND a.client_id IS NULL
WHERE t.template_code IN ('CLO_MODEL_STANDARD', 'CLO_MODEL_TARGET_STANDARD', 'CLO_MODEL_BASELINE_STANDARD')
  AND (a.attribute_code LIKE 'MODEL\_%' OR a.attribute_code LIKE 'TARGET\_%' OR a.attribute_code LIKE 'BASELINE\_%')
  AND NOT EXISTS (
      SELECT 1 FROM metadata_register.template_attribute_assignments x
      WHERE x.template_id = t.id AND x.attribute_id = a.id
  );

-- ============================================================
-- 5. Relationships. The parent is the record that points at the child, as POSITION_FUND does.
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('MODEL_FUND', 'Model portfolio of fund', 'CLO_MODEL', 'FUND', 'The CLO fund a model portfolio plans', 'MANY_TO_ONE', TRUE),
    ('TARGET_MODEL', 'Target in model', 'CLO_MODEL_TARGET', 'CLO_MODEL', 'The model a target belongs to', 'MANY_TO_ONE', TRUE),
    ('TARGET_SECURITY', 'Target security', 'CLO_MODEL_TARGET', 'SECURITY', 'The security a target plans to hold', 'MANY_TO_ONE', TRUE),
    ('BASELINE_MODEL', 'Baseline of model', 'CLO_MODEL_BASELINE', 'CLO_MODEL', 'The model a baseline names a point of', 'MANY_TO_ONE', TRUE),
    ('CLO_WAREHOUSE_FUND', 'Warehouse of CLO', 'FUND', 'FUND', 'A CLO fund (parent) and the separate warehouse fund that books its fills before closing (child)', 'ONE_TO_MANY', FALSE)
ON CONFLICT (relationship_code) DO UPDATE SET
    relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required;

-- The model records belong to the Funds module with the CLO surface, so a curated client with
-- Funds can read them once its modules are saved again (as supabase/seed/clo_book.sql does for
-- the CLO record types).
UPDATE tenancy.module_catalog
SET domain_codes = domain_codes || ARRAY(
        SELECT d FROM unnest(ARRAY['CLO_MODEL', 'CLO_MODEL_TARGET', 'CLO_MODEL_BASELINE']) AS d
        WHERE NOT (d = ANY (domain_codes)))
WHERE module_code = 'funds';

NOTIFY pgrst, 'reload schema';

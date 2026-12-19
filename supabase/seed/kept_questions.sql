-- The kept answers (kept.questions, migrations 20270630100000 and 20270640100000): what each
-- reads, whether it is kept ready in the background by default, and the GraphQL operation the
-- browser keeps a copy of. A client's own choice of what is kept ready is kept.client_warm,
-- set under Client Management > Kept ready; this file holds only the shared defaults.
-- Run whole: every row is an upsert.

INSERT INTO kept.questions (code, label, answered_by, reads, per_user, warm, note, operation, shown_on) VALUES
    ('DATA_QUALITY_DASHBOARD', 'Data quality dashboard', 'public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'data_quality', 'tenancy.entity_grants'], FALSE, TRUE,
     'Rules and values; not compliance.', 'DataQualityDashboard', 'Data quality > Dashboard'),
    ('STALE_VALUES', 'Stale values', 'public.stale_attributes_kept(text, integer, date, timestamptz, uuid, boolean)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'data_quality', 'tenancy.entity_grants'], FALSE, TRUE,
     'Values not received within the chosen days; read beside the Data quality dashboard.', 'StaleAttributes', 'Data quality > Freshness'),
    ('PROFORMA_SNAPSHOT', 'CLO book and Pro forma scores', 'compliance.proforma_snapshot_kept(uuid, jsonb, date, timestamptz, character varying, text[])',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', '-compliance.rule_evaluation_results', 'tenancy.entity_grants'], FALSE, TRUE,
     'Scores live; stored results are not read.', NULL, 'CLO surface and a deal''s Compliance > Pro forma'),
    ('DEAL_CAPACITY', 'Deal allocation capacity', 'compliance.deal_capacity_observations_kept(uuid[], jsonb, date, timestamptz, character varying, text[], boolean)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', '-compliance.rule_evaluation_results', 'tenancy.entity_grants'], FALSE, TRUE,
     'Scores live; stored results are not read.', NULL, 'A deal''s Allocation tab'),
    ('SHAPE_FACTS', 'Record shape facts', 'public.shape_facts(uuid, text, date, timestamptz)',
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'tenancy.entity_grants'], FALSE, FALSE,
     'Counts of what a record holds. One per record and cheap: kept, not warmed by default.', NULL, 'Which layout a fund or record page opens with'),
    ('OPERATIONS_BOOK', 'Operations book', NULL,
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', 'tenancy.entity_grants'], FALSE, FALSE,
     'Worked out in the app (operationsBook); reads stored compliance results.', 'OperationsBook', 'Operations'),
    ('FUND_REC_BOARD', 'Fund reconciliation board', NULL,
     ARRAY['golden_master', 'entity_instances', 'metadata_register', 'compliance', 'tenancy.entity_grants'], TRUE, FALSE,
     'Worked out in the app (fundRecBoard); names the reader in sign-off rules, so kept per person.', 'FundRecBoard', 'Fund rec')
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, answered_by = EXCLUDED.answered_by, reads = EXCLUDED.reads,
    per_user = EXCLUDED.per_user, warm = EXCLUDED.warm, note = EXCLUDED.note, operation = EXCLUDED.operation, shown_on = EXCLUDED.shown_on;

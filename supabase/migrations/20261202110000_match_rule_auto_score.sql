-- Where a match rule scores a file's names, and from what score it matches on its own.
--
-- A file's value that names a record (a fund, an issuer, a security) is matched exactly first, then by the
-- record's aliases and identifiers, then by names scored with the match rules. A scored match is taken on its
-- own only at or above the rule's auto score; between its minimum score and that it is suggested for a person to
-- accept. A value on a list is never taken on a score. See docs/MATCHING.md.
--
-- domain_codes: the record types a file's values and rows are scored against with this rule. Empty or null:
-- none, so a rule scores nothing in a load until it names its types. Tranches of one issuer have near-identical
-- names, so securities and positions are better left off.
-- auto_score: null keeps the default of 97.
--
-- Schema and a read grant only. The stock rule's types are set in supabase/seed/001_seed_data.sql.

ALTER TABLE metadata_register.match_rules
    ADD COLUMN IF NOT EXISTS auto_score NUMERIC
    CHECK (auto_score IS NULL OR (auto_score >= 0 AND auto_score <= 100));

ALTER TABLE metadata_register.match_rules
    ADD COLUMN IF NOT EXISTS domain_codes TEXT[];

COMMENT ON COLUMN metadata_register.match_rules.domain_codes IS
    'Record types whose names a file load scores with this rule. Empty: none.';

COMMENT ON COLUMN metadata_register.match_rules.auto_score IS
    'A file value matches a record on a name score of this or above on its own. Below it, down to min_score, it is only suggested. Null: 97.';

-- The file loader reads the rules with the service role (packages/mcp-server/src/feeds/match-rules.ts). Without
-- this it is refused and every load matches exactly only. Read only: tenant admins still edit them under row security.
GRANT SELECT ON metadata_register.match_rules TO service_role;
GRANT SELECT ON metadata_register.match_rule_clauses TO service_role;

NOTIFY pgrst, 'reload schema';

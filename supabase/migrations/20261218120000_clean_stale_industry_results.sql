-- Clean industry-concentration results scored before MOODYS_INDUSTRY_CODE was normalised
-- from labels to codes (20261129120000_registered_industry_values.sql).
--
-- The engine stores group_by_value exactly as it read the obligor's industry, so a run scored
-- before the normalisation holds the old label ("Consumer Goods: Durable", "Aerospace & Defense")
-- and the re-scored run holds the code (CONSUMER_GOODS_DURABLE, AEROSPACE_DEFENSE).
-- latest_fund_board_results keeps one row per (rule, fund, group), so the stale label group and
-- the fresh code group both surface as two rows for the same industry. The label rows are
-- obsolete: delete them and let the code rows stand (the next score replaces them anyway).
DELETE FROM compliance.rule_evaluation_results r
USING compliance.rules c
WHERE c.id = r.rule_id
  AND c.rule_code IN ('CLO_CONC_INDUSTRY', 'FAC_CONC_INDUSTRY')
  AND r.group_by_value IS NOT NULL
  AND r.group_by_value ~ '[^A-Z0-9_]';

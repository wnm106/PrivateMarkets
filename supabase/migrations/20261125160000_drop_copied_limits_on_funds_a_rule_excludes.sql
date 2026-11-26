-- Remove fund limits that were copied onto funds the rule itself excludes.
--
-- 20261121120000 (a fund limit is the only limit) gave every
-- allocation-eligible fund its own threshold row for each fund rule that
-- covered it, copied from the rule's default or rule-wide limit. "Covered"
-- read the rule's anchors without its ANCHOR conditions, so funds that fail
-- those conditions got limits too: on the hosted project, CLO tests (which
-- require a CLO transaction with a closing date) on 13 private credit funds.
--
-- The evaluator applies the ANCHOR conditions, so those rows never produced a
-- result. They did make compliance.deal_score_plans schedule the rule for the
-- fund, and deal capacity evaluated it for nothing on every deal those funds
-- could take, which was most of what remained of the Allocation tab's load.
--
-- This deletes only rows that migration wrote (its notes), on a fund that
-- fails the rule's current ANCHOR conditions. The rows are deleted rather than
-- closed: they were back-dated, so a closed row would still apply to past
-- As Of dates, and the limit never applied to these funds. A fund that later
-- meets the conditions gets a limit the ordinary way, on the fund thresholds
-- page.
--
-- guard: data-migration Limits copied by 20261121120000 onto funds the rule's own anchor conditions exclude; they never applied and cost an evaluation per deal.

DELETE FROM compliance.rule_thresholds t
USING compliance.rules r
CROSS JOIN LATERAL compliance.resolve_rule_version(r.id, CURRENT_DATE, NOW()) v
WHERE t.rule_id = r.id
  AND r.anchor_domain_code = 'FUND'
  AND v.id IS NOT NULL
  AND t.entity_id IS NOT NULL
  AND t.valid_to >= CURRENT_DATE
  AND t.notes LIKE '%when fund limits became the only limits.'
  AND EXISTS (
      SELECT 1 FROM compliance.rule_conditions c
      WHERE c.rule_version_id = v.id AND c.applies_to = 'ANCHOR'
  )
  AND NOT compliance.entity_matches_conditions(t.entity_id, v.id, 'ANCHOR', CURRENT_DATE, NOW(), 'GOLDEN');

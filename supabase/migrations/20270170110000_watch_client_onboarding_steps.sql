-- Kept answers see writes to the per-client onboarding steps.
--
-- 20270103100000_client_onboarding_steps (PR 104) made metadata_register.client_onboarding_steps
-- after 20270101140000_kept_answers_follow_sources registered the tables that existed then, so a
-- kept answer that reads the steps never heard when they changed. Register it the way
-- 20270120100000_shape_facts registers its table.
SELECT kept.watch('metadata_register.client_onboarding_steps');

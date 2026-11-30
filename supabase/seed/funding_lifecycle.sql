-- Funding plan and deal life cycle: the end states a plan or a deal can reach without being funded.
-- Global list values, for every client. Safe to run again.
--
--   FUNDING_STATUS  WITHDRAWN  A plan dropped before it was committed. Nothing was traded.
--                   CANCELLED  A committed trade that was busted before the books took it.
--                              Its change to the position is retracted back to the trade date.
--   DEAL_STAGE      CANCELLED  A deal that will not close. Its open plans are withdrawn.
--
-- ISSUED means traded (committed, the accounting system has not booked it yet) and FUNDED means
-- booked. Both were already in the list.

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, is_active, level)
SELECT l.id, v.code, v.label, v.ord, TRUE, 1
FROM metadata_register.reference_lists l
JOIN (VALUES
    ('FUNDING_STATUS', 'WITHDRAWN', 'Withdrawn', 5),
    ('FUNDING_STATUS', 'CANCELLED', 'Cancelled', 6),
    ('DEAL_STAGE', 'CANCELLED', 'Cancelled', 7)
) AS v(list_code, code, label, ord) ON v.list_code = l.list_code
WHERE l.client_id IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM metadata_register.reference_list_values x
      WHERE x.list_id = l.id AND x.value_code = v.code
  );

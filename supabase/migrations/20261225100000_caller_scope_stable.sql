-- tenancy.caller_scope() is STABLE, so a view's per-row columns wait for its LIMIT.
--
-- Why: 20261222110000_caller_scope made caller_scope() VOLATILE, because it writes
-- its answer to a setting. The value and record read policies call it, so every
-- subquery that reads values or records under row security now held a volatile
-- function. Postgres never postpones a volatile expression past a sort, so a
-- list page such as public.entity_master (ORDER BY entity_name LIMIT 20) worked
-- out its per-row value and link arrays for every record of the domain before
-- keeping 20. On hosted the record list page went from 1,386 to 38,506 blocks
-- (46 ms to 312 ms) for a domain of 1,169 records.
--
-- STABLE is what the function promises: within one statement it returns the
-- same answer (the setting it writes only spares later statements the work).
-- The identity functions it replaces were STABLE too. Nothing else changes.

ALTER FUNCTION tenancy.caller_scope() STABLE;

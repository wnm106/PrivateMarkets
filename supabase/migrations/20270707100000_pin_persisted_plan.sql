-- Keep the persisted-winner reader on a plan made for its actual record set.
-- The generic plan cannot tell how many records a page asks for and falls back
-- to scanning far more of the value table; the custom plan finds one winner per
-- record and attribute through the persisted-winner index.

ALTER FUNCTION golden_master.persisted_attribute_values(uuid[], uuid[], date, timestamp with time zone)
    SET plan_cache_mode = 'force_custom_plan';

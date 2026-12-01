-- Index the golden value's link to its source value.
--
-- golden_master.entity_attribute_values.source_value_id references
-- entity_instances.source_attribute_values(id) with no index. Every delete of a
-- source value runs the foreign-key check "is any golden value still pointing
-- at this row?", which was a scan of the whole value table (827 MB, ~430k rows
-- on hosted) per source row. Deleting the 12k bench source values could not
-- finish inside the two-minute query limit.
--
-- No result changes: an index never changes what a query returns.

CREATE INDEX IF NOT EXISTS idx_eav_source_value
  ON golden_master.entity_attribute_values (source_value_id)
  WHERE source_value_id IS NOT NULL;

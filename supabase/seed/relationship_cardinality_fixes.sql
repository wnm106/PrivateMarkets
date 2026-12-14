-- Many positions hold one security, and many securities are issued by one issuer.
--
-- POSITION_SECURITY and SECURITY_ISSUER were left at the column default, ONE_TO_ONE,
-- while their inverses (SECURITY_POSITION, ISSUER_SECURITY) say one security has many
-- positions and one issuer has many securities. Read up from a security or an issuer,
-- ONE_TO_ONE treated the many side as a single record (parent-entities.ts), and the
-- Tapestrai Loom drew no split end on it.
--
-- Shared rows only; a client's own copy keeps its value. Safe to run again.

UPDATE metadata_register.relationship_types
SET cardinality = 'MANY_TO_ONE'
WHERE relationship_code IN ('POSITION_SECURITY', 'SECURITY_ISSUER')
  AND client_id IS NULL
  AND cardinality IS DISTINCT FROM 'MANY_TO_ONE';

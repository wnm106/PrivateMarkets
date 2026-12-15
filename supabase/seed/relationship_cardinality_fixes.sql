-- Many positions hold one security, and many securities are issued by one issuer.
--
-- POSITION_SECURITY and SECURITY_ISSUER were left at the column default, ONE_TO_ONE,
-- while their inverses (SECURITY_POSITION, ISSUER_SECURITY) say one security has many
-- positions and one issuer has many securities. Read up from a security or an issuer,
-- ONE_TO_ONE treated the many side as a single record (parent-entities.ts), and the
-- Knowledge graph drew no split end on it.
--
-- Shared rows only; a client's own copy keeps its value. Safe to run again.

UPDATE metadata_register.relationship_types
SET cardinality = 'MANY_TO_ONE'
WHERE relationship_code IN ('POSITION_SECURITY', 'SECURITY_ISSUER')
  AND client_id IS NULL
  AND cardinality IS DISTINCT FROM 'MANY_TO_ONE';

-- The other shared types left at the ONE_TO_ONE default that are many to one: many
-- positions, accounts and orders belong to one fund; many orders go through one account,
-- in one security, with one counterparty; many trades fill one order.
UPDATE metadata_register.relationship_types
SET cardinality = 'MANY_TO_ONE'
WHERE relationship_code IN ('POSITION_FUND', 'ACCOUNT_FUND', 'ORDER_FUND', 'ORDER_ACCOUNT', 'ORDER_SECURITY', 'ORDER_COUNTERPARTY', 'TRADE_ORDER')
  AND client_id IS NULL
  AND cardinality IS DISTINCT FROM 'MANY_TO_ONE';

-- ISSUER_PARENT's links hold the parent company as the parent and the subsidiary as the
-- child (coverage runs from the parent, 20261125200000): one parent, many subsidiaries.
UPDATE metadata_register.relationship_types
SET cardinality = 'ONE_TO_MANY'
WHERE relationship_code = 'ISSUER_PARENT'
  AND client_id IS NULL
  AND cardinality IS DISTINCT FROM 'ONE_TO_MANY';

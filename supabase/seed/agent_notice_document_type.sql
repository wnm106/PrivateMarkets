-- An agent's notice is a kind of document of its own (docs/AGENT_NOTICES.md).
--
-- Each notice received on Accounting > Agent notices is kept as a searchable document of this type,
-- linked to its facility (role FACILITY) and its borrower (role BORROWER) once the facility is known,
-- so the notice is on the facility's Documents tab beside its credit agreement. Shared by every client,
-- like the other document types. Safe to run again.

INSERT INTO docs.document_types (client_id, type_code, type_name, description)
SELECT NULL, 'AGENT_NOTICE', 'Agent notice',
       'A notice from a loan''s administrative agent: a rate set or rollover, a scheduled or early paydown, interest, PIK or a fee, or an amendment or restructuring. It states what happened to the whole facility, for every lender, and sometimes our share.'
WHERE NOT EXISTS (
    SELECT 1 FROM docs.document_types WHERE client_id IS NULL AND type_code = 'AGENT_NOTICE'
);

-- A borrower's compliance certificate is a kind of document of its own.
--
-- The Borrower financials workflow reads the certificate a borrower sends with its
-- quarter and now keeps it as a searchable document, attached to the borrower and
-- its deal (attach_stored_file). It is filed under this type, beside the financial
-- statements it certifies, so a search of a deal's documents can ask for
-- certificates alone. Shared by every client, like the other document types.

INSERT INTO docs.document_types (client_id, type_code, type_name, description)
SELECT NULL, 'COMPLIANCE_CERTIFICATE', 'Compliance certificate',
       'A borrower''s certificate of its financial covenants for a test period: each covenant''s figure, its limit, how it is calculated, and whether it complies.'
WHERE NOT EXISTS (
    SELECT 1 FROM docs.document_types WHERE client_id IS NULL AND type_code = 'COMPLIANCE_CERTIFICATE'
);

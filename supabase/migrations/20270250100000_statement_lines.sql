-- One line structure for a fund's statements (Accounting > Statements).
--
-- The book's own statements were laid out account by account from the trial balance, and the
-- NAV statement in the NAV chart's lines (the lines the administrator reports on), so the two
-- showed different line items. Both now use the NAV chart:
--
--   accounting.accounts.statement_line   the NAV chart line (a NAV_STATEMENT attribute code) the
--                                        account reports on. The book's statements add each
--                                        line up from its accounts and show them under it.
--   navLine.ledgerSum                    on a chart line's attribute (supabase/seed/
--                                        nav_statement_ledger_sums.sql): how the ledger works out
--                                        a total or a line no account posts to, from other lines.
--
-- accounting.setup_for hands both to the page: each account's statementLine, and the chart as
-- statementLines. A client's own account row replaces the shared one code for code, so a client
-- maps its accounts differently by keeping its own rows.

ALTER TABLE accounting.accounts ADD COLUMN IF NOT EXISTS statement_line TEXT;
COMMENT ON COLUMN accounting.accounts.statement_line IS
    'The NAV chart line (a NAV_STATEMENT attribute code) the account reports on in the fund''s statements. Null: on no line; the statements list it apart.';

CREATE OR REPLACE FUNCTION accounting.setup_for(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, metadata_register, pg_temp
AS $$
    SELECT jsonb_build_object(
        'bases', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', b.code, 'label', b.label, 'kind', b.kind, 'engineReady', b.engine_ready) ORDER BY b.kind, b.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.bases
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) b
        ), '[]'::JSONB),
        'eventTypes', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label, 'level', t.level, 'effect', t.effect, 'cashflowTypes', to_jsonb(t.cashflow_types), 'accruedInterest', t.accrued_interest) ORDER BY t.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.event_types
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY code, client_id NULLS LAST
            ) t
        ), '[]'::JSONB),
        'accounts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'type', a.account_type, 'parent', a.parent_code, 'isControl', a.is_control, 'isHeader', a.is_header, 'statementLine', a.statement_line) ORDER BY a.code)
            FROM (
                SELECT DISTINCT ON (code) * FROM accounting.accounts
                WHERE (client_id IS NULL OR client_id = p_client_id) AND is_active
                ORDER BY code, client_id NULLS LAST
            ) a
        ), '[]'::JSONB),
        'accountMap', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('basis', m.basis_code, 'bookId', m.book_id, 'role', m.role_code, 'account', m.account_code))
            FROM (
                SELECT DISTINCT ON (COALESCE(basis_code, ''), book_id, role_code) * FROM accounting.account_map
                WHERE client_id IS NULL OR client_id = p_client_id
                ORDER BY COALESCE(basis_code, ''), book_id, role_code, client_id NULLS LAST
            ) m
        ), '[]'::JSONB),
        -- A client's rows for an event type and basis replace every shared row for that pair.
        'rules', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('eventType', r.event_type, 'basis', r.basis_code, 'lineNo', r.line_no, 'role', r.role_code, 'side', r.side, 'amountKey', r.amount_key, 'cause', r.cause) ORDER BY r.event_type, r.basis_code, r.line_no)
            FROM accounting.posting_rules r
            WHERE r.client_id = p_client_id
               OR (r.client_id IS NULL AND NOT EXISTS (
                    SELECT 1 FROM accounting.posting_rules c
                    WHERE c.client_id = p_client_id AND c.event_type = r.event_type
                      AND c.basis_code IS NOT DISTINCT FROM r.basis_code
               ))
        ), '[]'::JSONB),
        'policies', COALESCE((
            -- Newest first: of two rows for the same scope and day, the one set last wins.
            SELECT jsonb_agg(jsonb_build_object('basis', p.basis_code, 'key', p.policy_key, 'value', p.value, 'bookId', p.book_id, 'positionId', p.position_id, 'securityId', p.security_id,
                                                'validFrom', p.valid_from, 'setAt', p.created_at) ORDER BY p.created_at DESC)
            FROM accounting.policies p
            WHERE p.client_id IS NULL OR p.client_id = p_client_id
        ), '[]'::JSONB),
        'roles', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'label', label) ORDER BY code) FROM accounting.account_roles), '[]'::JSONB),
        -- The NAV chart: the lines the fund's statements are laid out in, shared and the client's own.
        'statementLines', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'code', r.attribute_code, 'name', r.attribute_name,
                       'section', r.validation_rules->'navLine'->>'section',
                       'role', COALESCE(r.validation_rules->'navLine'->>'role', 'LINE'),
                       'indent', COALESCE((r.validation_rules->'navLine'->>'indent')::INTEGER, 0),
                       'order', COALESCE(r.display_group, 0),
                       'ledgerSum', r.validation_rules->'navLine'->'ledgerSum')
                   ORDER BY COALESCE(r.display_group, 0), r.attribute_code)
            FROM metadata_register.attribute_register r
            WHERE r.domain_code = 'NAV_STATEMENT'
              AND (r.client_id IS NULL OR r.client_id = p_client_id)
              AND r.validation_rules->'navLine'->>'section' IS NOT NULL
        ), '[]'::JSONB)
    );
$$;

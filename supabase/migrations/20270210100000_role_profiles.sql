-- Standard role profiles and a capability map (docs/ROLES.md).
--
-- The rights engine stays as it is: roles hold permission codes and tenancy.has_permission is the one
-- check. This adds what a person setting up a user needs to choose well:
--   1. Each right carries its area, label and order, so the admin page groups them.
--   2. Each role carries its kind: a PROFILE (a job), an ADD_ON (stacked on a profile) or a SERVICE
--      account role (never given to a person), and its order.
--   3. Two rights: accounting.approve (approve another person's booking or journal, return, close or
--      reopen a month) and surface.manage (checked by the shape-facts policy since 20270120100000, never
--      created until now).
--   4. Seven new shared roles and one add-on, and the existing shared roles reshaped to fit their job.
--      Only rights are added to Client Administrator, so nobody who holds it loses anything.
--   5. Approvals and month close check accounting.approve.
--   6. A client's own role may not reuse a shared role's code (client codes may clash across clients,
--      never with shared codes).

-- 1. Areas and labels on rights.
ALTER TABLE tenancy.permissions
    ADD COLUMN IF NOT EXISTS area TEXT,
    ADD COLUMN IF NOT EXISTS label TEXT,
    ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 1000;
COMMENT ON COLUMN tenancy.permissions.area IS 'The area the right belongs to (Records, Accounting, ...), for grouping on the admin page.';
COMMENT ON COLUMN tenancy.permissions.label IS 'Short name of the right as the admin page shows it.';

-- 2. Kind and order on roles.
ALTER TABLE tenancy.roles
    ADD COLUMN IF NOT EXISTS profile_kind TEXT NOT NULL DEFAULT 'PROFILE',
    ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 1000;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'roles_profile_kind_check') THEN
        ALTER TABLE tenancy.roles ADD CONSTRAINT roles_profile_kind_check CHECK (profile_kind IN ('PROFILE', 'ADD_ON', 'SERVICE'));
    END IF;
END $$;
COMMENT ON COLUMN tenancy.roles.profile_kind IS
    'PROFILE: a job a person is set up as. ADD_ON: stacked on a profile for one extra duty. SERVICE: for a service account, never offered when inviting a person.';

-- 3. The two new rights, then area, label and order for every right.
-- guard: data-migration the rights catalog is checked by policies and functions, so it ships with them.
INSERT INTO tenancy.permissions (permission_code, description) VALUES
    ('accounting.approve', 'Approve another person''s workflow booking or manual journal, and return, close or reopen a month'),
    ('surface.manage', 'Change the client''s surface layouts and the facts that pick a surface')
ON CONFLICT (permission_code) DO NOTHING;

UPDATE tenancy.permissions p
SET area = v.area, label = v.label, sort_order = v.sort_order
FROM (VALUES
    ('entity.read',                  'Records',                 'Read records',                 110),
    ('entity.write',                 'Records',                 'Create and edit records',      120),
    ('entity.delete',                'Records',                 'Archive and delete records',   130),
    ('entity_access.manage',         'Records',                 'Close records to roles',       140),
    ('responsibility.manage',        'Records',                 'Assign responsibility',        150),
    ('feed.manage',                  'Data intake',             'Manage feeds and connections', 210),
    ('load.promote',                 'Data intake',             'Promote and revert loads',     220),
    ('job.manage',                   'Data intake',             'Manage jobs',                  230),
    ('dq.manage',                    'Data quality',            'Manage data quality',          310),
    ('compliance.manage',            'Portfolio compliance',    'Manage compliance rules',      410),
    ('kyc.read',                     'KYC and AML',             'Read KYC standing',            510),
    ('kyc.manage',                   'KYC and AML',             'Work KYC cases',               520),
    ('kyc.approve',                  'KYC and AML',             'Approve KYC decisions',        530),
    ('kyc.pii.read',                 'KYC and AML',             'Read identity details',        540),
    ('kyc.sar',                      'KYC and AML',             'Suspicious activity reports',  550),
    ('accounting.manage',            'Accounting',              'Book and run the books',       610),
    ('accounting.approve',           'Accounting',              'Approve bookings, close months', 620),
    ('workflow.run',                 'Workflows and agents',    'Run workflows',                710),
    ('workflow.review',              'Workflows and agents',    'Approve workflow changes',     720),
    ('workflow.manage',              'Workflows and agents',    'Build workflows',              730),
    ('agent.manage',                 'Workflows and agents',    'Manage agents',                740),
    ('document.manage',              'Reporting and documents', 'Manage documents',             810),
    ('report.design',                'Reporting and documents', 'Design reports',               820),
    ('surface.manage',               'Workspace setup',         'Manage surfaces',              910),
    ('assistant.connections.manage', 'Workspace setup',         'Connect assistant tools',      920),
    ('user.manage',                  'Administration',          'Manage people',                1010),
    ('role.manage',                  'Administration',          'Manage roles',                 1020),
    ('support.manage',               'Administration',          'Answer support requests',      1030),
    ('client.manage',                'Administration',          'Client settings (staff)',      1040)
) AS v(code, area, label, sort_order)
WHERE p.permission_code = v.code;

-- 4. Shared roles: the new ones, then kind, order and description for each.
INSERT INTO tenancy.roles (client_id, role_code, role_name, description, is_system_role) VALUES
    (NULL, 'CONFIG_ADMIN', 'Configuration Admin', 'Sets up the workspace: surfaces, report templates, documents, workflows, agents and assistant connections. Reads records, does not edit them.', TRUE),
    (NULL, 'DEAL_TEAM', 'Deal Team', 'Originates and runs deals: edits records, adds documents, runs workflows and says who owns what. Reads KYC standing.', TRUE),
    (NULL, 'CREDIT_ANALYST', 'Credit Analyst', 'Borrower financials, covenants and credit reviews: edits records, adds documents and runs workflows.', TRUE),
    (NULL, 'FUND_ACCOUNTANT', 'Fund Accountant', 'Books workflows, journals and capital, runs the books, locks days, promotes cash and administrator loads and submits months for close.', TRUE),
    (NULL, 'CONTROLLER', 'Controller', 'Fund Accountant, plus approving other people''s bookings and journals, closing months and approving workflow changes.', TRUE),
    (NULL, 'INVESTOR_RELATIONS', 'Investor Relations', 'Investors and their onboarding: edits records, works KYC cases without identity details, adds documents and runs workflows.', TRUE),
    (NULL, 'AUDITOR', 'Auditor', 'Reads every record, book and figure, and investors'' KYC standing. Changes nothing.', TRUE),
    (NULL, 'WORKFLOW_APPROVER', 'Workflow Approver', 'Add-on: approve or reject the changes a workflow proposes.', TRUE)
ON CONFLICT (role_code) WHERE client_id IS NULL DO NOTHING;

UPDATE tenancy.roles r
SET profile_kind = v.kind, sort_order = v.sort_order, description = COALESCE(v.description, r.description), updated_at = NOW()
FROM (VALUES
    ('CLIENT_ADMIN',       'PROFILE', 10,  'Full control within the client: people, roles, record access, data, accounting, setup. KYC approval, identity details and SAR stay with Compliance and the MLRO.'),
    ('CONFIG_ADMIN',       'PROFILE', 20,  NULL),
    ('DEAL_TEAM',          'PROFILE', 30,  NULL),
    ('CREDIT_ANALYST',     'PROFILE', 40,  NULL),
    ('FUND_ACCOUNTANT',    'PROFILE', 50,  NULL),
    ('CONTROLLER',         'PROFILE', 60,  NULL),
    ('COMPLIANCE',         'PROFILE', 70,  'Portfolio compliance rules and KYC: reads records, approves KYC decisions and reads identity details.'),
    ('MLRO',               'PROFILE', 80,  'Money laundering reporting officer: every KYC right, including suspicious activity reports and escalated alerts.'),
    ('DATA_STEWARD',       'PROFILE', 90,  'Owns data intake and quality: edits, merges and archives records, manages feeds, jobs and loads, resolves data quality and approves workflow changes.'),
    ('INVESTOR_RELATIONS', 'PROFILE', 100, NULL),
    ('ANALYST',            'PROFILE', 110, 'Reads every record and KYC standing, and runs workflows.'),
    ('AUDITOR',            'PROFILE', 120, NULL),
    ('VIEWER',             'PROFILE', 130, 'Reads records. The role a new sign-in gets until someone assigns another.'),
    ('WORKFLOW_APPROVER',  'ADD_ON',  210, NULL),
    ('WORKFLOW_SERVICE',   'SERVICE', 910, NULL),
    ('SUPPORT_AGENT',      'SERVICE', 920, NULL)
) AS v(code, kind, sort_order, description)
WHERE r.role_code = v.code AND r.client_id IS NULL;

-- Each shared people-role gets exactly these rights. Service roles are left as they are.
-- guard: data-migration the shared roles are the defaults every client starts from; on Dec 12 only Client Administrator had holders, and it only gains rights.
CREATE TEMP TABLE _role_rights (role_code TEXT, permission_code TEXT) ON COMMIT DROP;
INSERT INTO _role_rights VALUES
    ('CLIENT_ADMIN', 'entity.read'), ('CLIENT_ADMIN', 'entity.write'), ('CLIENT_ADMIN', 'entity.delete'),
    ('CLIENT_ADMIN', 'entity_access.manage'), ('CLIENT_ADMIN', 'responsibility.manage'),
    ('CLIENT_ADMIN', 'feed.manage'), ('CLIENT_ADMIN', 'load.promote'), ('CLIENT_ADMIN', 'job.manage'),
    ('CLIENT_ADMIN', 'dq.manage'), ('CLIENT_ADMIN', 'compliance.manage'),
    ('CLIENT_ADMIN', 'kyc.read'), ('CLIENT_ADMIN', 'kyc.manage'),
    ('CLIENT_ADMIN', 'accounting.manage'), ('CLIENT_ADMIN', 'accounting.approve'),
    ('CLIENT_ADMIN', 'workflow.run'), ('CLIENT_ADMIN', 'workflow.review'), ('CLIENT_ADMIN', 'workflow.manage'), ('CLIENT_ADMIN', 'agent.manage'),
    ('CLIENT_ADMIN', 'document.manage'), ('CLIENT_ADMIN', 'report.design'),
    ('CLIENT_ADMIN', 'surface.manage'), ('CLIENT_ADMIN', 'assistant.connections.manage'),
    ('CLIENT_ADMIN', 'user.manage'), ('CLIENT_ADMIN', 'role.manage'), ('CLIENT_ADMIN', 'support.manage'),

    ('CONFIG_ADMIN', 'entity.read'), ('CONFIG_ADMIN', 'surface.manage'), ('CONFIG_ADMIN', 'report.design'),
    ('CONFIG_ADMIN', 'document.manage'), ('CONFIG_ADMIN', 'workflow.manage'), ('CONFIG_ADMIN', 'agent.manage'),
    ('CONFIG_ADMIN', 'assistant.connections.manage'),

    ('DEAL_TEAM', 'entity.read'), ('DEAL_TEAM', 'entity.write'), ('DEAL_TEAM', 'responsibility.manage'),
    ('DEAL_TEAM', 'document.manage'), ('DEAL_TEAM', 'workflow.run'), ('DEAL_TEAM', 'kyc.read'),

    ('CREDIT_ANALYST', 'entity.read'), ('CREDIT_ANALYST', 'entity.write'), ('CREDIT_ANALYST', 'document.manage'),
    ('CREDIT_ANALYST', 'workflow.run'),

    ('FUND_ACCOUNTANT', 'entity.read'), ('FUND_ACCOUNTANT', 'entity.write'), ('FUND_ACCOUNTANT', 'accounting.manage'),
    ('FUND_ACCOUNTANT', 'load.promote'), ('FUND_ACCOUNTANT', 'document.manage'), ('FUND_ACCOUNTANT', 'workflow.run'),

    ('CONTROLLER', 'entity.read'), ('CONTROLLER', 'entity.write'), ('CONTROLLER', 'accounting.manage'),
    ('CONTROLLER', 'accounting.approve'), ('CONTROLLER', 'load.promote'), ('CONTROLLER', 'document.manage'),
    ('CONTROLLER', 'workflow.run'), ('CONTROLLER', 'workflow.review'),

    ('COMPLIANCE', 'entity.read'), ('COMPLIANCE', 'compliance.manage'), ('COMPLIANCE', 'kyc.read'),
    ('COMPLIANCE', 'kyc.manage'), ('COMPLIANCE', 'kyc.approve'), ('COMPLIANCE', 'kyc.pii.read'),

    ('MLRO', 'entity.read'), ('MLRO', 'kyc.read'), ('MLRO', 'kyc.manage'), ('MLRO', 'kyc.approve'),
    ('MLRO', 'kyc.pii.read'), ('MLRO', 'kyc.sar'),

    ('DATA_STEWARD', 'entity.read'), ('DATA_STEWARD', 'entity.write'), ('DATA_STEWARD', 'entity.delete'),
    ('DATA_STEWARD', 'dq.manage'), ('DATA_STEWARD', 'feed.manage'), ('DATA_STEWARD', 'load.promote'),
    ('DATA_STEWARD', 'job.manage'), ('DATA_STEWARD', 'workflow.run'), ('DATA_STEWARD', 'workflow.review'),

    ('INVESTOR_RELATIONS', 'entity.read'), ('INVESTOR_RELATIONS', 'entity.write'), ('INVESTOR_RELATIONS', 'kyc.read'),
    ('INVESTOR_RELATIONS', 'kyc.manage'), ('INVESTOR_RELATIONS', 'document.manage'), ('INVESTOR_RELATIONS', 'workflow.run'),

    ('ANALYST', 'entity.read'), ('ANALYST', 'kyc.read'), ('ANALYST', 'workflow.run'),

    ('AUDITOR', 'entity.read'), ('AUDITOR', 'kyc.read'),

    ('VIEWER', 'entity.read'),

    ('WORKFLOW_APPROVER', 'entity.read'), ('WORKFLOW_APPROVER', 'workflow.review');

DO $$
DECLARE
    v_missing TEXT;
BEGIN
    SELECT string_agg(DISTINCT g.permission_code, ', ') INTO v_missing
    FROM _role_rights g LEFT JOIN tenancy.permissions p ON p.permission_code = g.permission_code
    WHERE p.id IS NULL;
    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'Role profiles name rights that do not exist: %', v_missing;
    END IF;
END $$;

DELETE FROM tenancy.role_permissions rp
USING tenancy.roles r, tenancy.permissions p
WHERE rp.role_id = r.id AND rp.permission_id = p.id
  AND r.client_id IS NULL
  AND r.role_code IN (SELECT DISTINCT role_code FROM _role_rights)
  AND NOT EXISTS (SELECT 1 FROM _role_rights g WHERE g.role_code = r.role_code AND g.permission_code = p.permission_code);

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM _role_rights g
JOIN tenancy.roles r ON r.role_code = g.role_code AND r.client_id IS NULL
JOIN tenancy.permissions p ON p.permission_code = g.permission_code
ON CONFLICT DO NOTHING;

-- 6. A client's own role never reuses a shared role's code, and a new shared role never takes a code a
--    client already uses.
CREATE OR REPLACE FUNCTION tenancy.role_code_not_shared()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
    IF NEW.client_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM tenancy.roles r WHERE r.client_id IS NULL AND upper(r.role_code) = upper(NEW.role_code)
    ) THEN
        RAISE EXCEPTION 'The role code % is a shared role''s code. Choose another code for the client''s own role.', NEW.role_code
            USING ERRCODE = '23505';
    END IF;
    IF NEW.client_id IS NULL AND EXISTS (
        SELECT 1 FROM tenancy.roles r WHERE r.client_id IS NOT NULL AND upper(r.role_code) = upper(NEW.role_code)
    ) THEN
        RAISE EXCEPTION 'The role code % is already used by a client''s own role.', NEW.role_code
            USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION tenancy.role_code_not_shared() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_roles_code_not_shared ON tenancy.roles;
CREATE TRIGGER trg_roles_code_not_shared
    BEFORE INSERT OR UPDATE OF role_code, client_id ON tenancy.roles
    FOR EACH ROW EXECUTE FUNCTION tenancy.role_code_not_shared();

-- 5. Approvals and month close need accounting.approve. Bodies are the current ones with only the
--    new check added (or the code changed from accounting.manage).

CREATE OR REPLACE FUNCTION public.accounting_workflow_approvers()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'accounting', 'tenancy', 'pg_temp'
AS $function$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('userId', a.user_id, 'name', COALESCE(pr.display_name, 'Someone'), 'clientId', a.client_id)
                              ORDER BY pr.display_name, a.user_id), '[]'::JSONB)
    FROM (
        SELECT DISTINCT ur.user_id, ur.client_id
        FROM tenancy.user_roles ur
        JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
        JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE p.permission_code = 'accounting.approve'
          AND ur.client_id IN (SELECT tenancy.current_client_ids())
          AND ur.user_id IS DISTINCT FROM auth.uid()
    ) a
    LEFT JOIN tenancy.profiles pr ON pr.id = a.user_id;
$function$;

CREATE OR REPLACE FUNCTION public.accounting_workflow_request_approval(p_batch_id uuid, p_approver_id uuid DEFAULT NULL::uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'accounting', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_batch accounting.workflow_batches;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR v_batch.created_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'There is no such draft of yours.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be sent for approval. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    PERFORM accounting.workflow_books_client(v_batch.book_ids);
    IF p_approver_id IS NOT NULL THEN
        IF p_approver_id IS NOT DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The approver must be someone other than you.' USING ERRCODE = '22023';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM tenancy.user_roles ur
            JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
            JOIN tenancy.permissions p ON p.id = rp.permission_id
            WHERE ur.user_id = p_approver_id AND ur.client_id = v_batch.client_id AND p.permission_code = 'accounting.approve'
        ) THEN
            RAISE EXCEPTION 'That person cannot approve: they need the accounting.approve right in this client.' USING ERRCODE = '22023';
        END IF;
    END IF;
    UPDATE accounting.workflow_batches
    SET status = 'AWAITING_APPROVAL', approver_id = p_approver_id, requested_at = NOW(),
        decision_note = NULLIF(btrim(COALESCE(p_note, '')), ''), decided_by = NULL, updated_at = NOW()
    WHERE id = p_batch_id
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$function$;

CREATE OR REPLACE FUNCTION public.accounting_workflow_approve_begin(p_batch_id uuid, p_title text, p_effective_date date, p_book_ids uuid[], p_params jsonb DEFAULT '{}'::jsonb, p_legs jsonb DEFAULT '[]'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'accounting', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_batch accounting.workflow_batches;
    v_client UUID;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_read(v_batch.book_ids[1]) THEN
        RAISE EXCEPTION 'There is no such booking, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'AWAITING_APPROVAL' THEN
        RAISE EXCEPTION 'Only a booking awaiting approval can be approved. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    IF v_batch.created_by IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'A second person approves: you made this booking.' USING ERRCODE = '42501';
    END IF;
    IF v_batch.approver_id IS NOT NULL AND v_batch.approver_id IS DISTINCT FROM auth.uid() AND NOT ops.is_service_role() THEN
        RAISE EXCEPTION 'This booking is waiting for another approver.' USING ERRCODE = '42501';
    END IF;
    v_client := accounting.workflow_books_client(p_book_ids);
    IF v_client IS DISTINCT FROM v_batch.client_id OR NOT accounting.can_manage_all(v_batch.book_ids) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to every book this touches.' USING ERRCODE = '42501';
    END IF;
    IF NOT tenancy.has_permission(v_batch.client_id, 'accounting.approve') THEN
        RAISE EXCEPTION 'You need the accounting.approve right to approve a booking.' USING ERRCODE = '42501';
    END IF;
    IF p_effective_date IS NULL THEN
        RAISE EXCEPTION 'Give the date the workflow takes effect.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.workflow_batches
    SET status = 'BOOKING', approved_by = auth.uid(), approved_at = NOW(), decided_by = auth.uid(),
        title = btrim(p_title), effective_date = p_effective_date, params = COALESCE(p_params, '{}'::JSONB), legs = COALESCE(p_legs, '[]'::JSONB),
        book_ids = ARRAY(SELECT DISTINCT b FROM unnest(p_book_ids) b), updated_at = NOW()
    WHERE id = p_batch_id;
    RETURN p_batch_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.accounting_decide_manual_journal(p_book_id uuid, p_key text, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'accounting', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_current accounting.events;
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_name TEXT;
    v_status TEXT;
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF NOT tenancy.has_permission(accounting.client_of(p_book_id), 'accounting.approve') THEN
        RAISE EXCEPTION 'You need the accounting.approve right to approve or reject a journal.' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.events
    WHERE book_id = p_book_id AND event_key = p_key AND superseded_at IS NULL AND source_kind = 'MANUAL_JOURNAL';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such journal on this book.' USING ERRCODE = 'P0002';
    END IF;
    IF v_current.status <> 'PROPOSED' THEN
        RAISE EXCEPTION 'Only a journal waiting for approval can be approved or rejected.' USING ERRCODE = '22023';
    END IF;
    IF p_approve AND (v_current.detail ->> 'enteredBy')::UUID IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'You entered this journal. A second person approves it.' USING ERRCODE = '42501';
    END IF;
    IF NOT p_approve AND v_note IS NULL THEN
        RAISE EXCEPTION 'Say why the journal is rejected.' USING ERRCODE = '22023';
    END IF;
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();
    v_status := CASE WHEN p_approve THEN 'ACTIVE' ELSE 'CANCELLED' END;
    PERFORM accounting.restate_manual_journal(v_current, v_status, v_current.detail || CASE WHEN p_approve
        THEN jsonb_build_object('approvedBy', auth.uid(), 'approvedByName', v_name, 'approvedAt', clock_timestamp(), 'approvalNote', v_note)
        ELSE jsonb_build_object('rejectedBy', auth.uid(), 'rejectedByName', v_name, 'rejectedAt', clock_timestamp(), 'rejectionNote', v_note) END);
    IF p_approve THEN
        PERFORM public.accounting_request_run(p_book_id, NULL);
    END IF;
    RETURN jsonb_build_object('key', p_key, 'status', v_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.accounting_close_period(p_book_id uuid, p_basis_code text, p_period_end date, p_action text, p_note text DEFAULT NULL::text, p_figures jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'accounting', 'golden_master', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_action TEXT := upper(btrim(COALESCE(p_action, '')));
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_starts DATE;
    v_status TEXT;
    v_last accounting.period_closes;
    v_prior DATE;
    v_locked DATE;
    v_refusal TEXT;
    v_two BOOLEAN;
    v_name TEXT;
    v_cert golden_master.certifications;
    v_cert_id UUID;
    v_lock JSONB;
    v_write TEXT;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_action NOT IN ('SUBMIT', 'RETURN', 'CLOSE', 'REOPEN') THEN
        RAISE EXCEPTION 'The action must be SUBMIT, RETURN, CLOSE or REOPEN.' USING ERRCODE = '22023';
    END IF;
    IF v_action IN ('RETURN', 'CLOSE', 'REOPEN') AND NOT tenancy.has_permission(v_client, 'accounting.approve') THEN
        RAISE EXCEPTION 'You need the accounting.approve right to return, close or reopen a month. Submitting it needs only accounting.manage.' USING ERRCODE = '42501';
    END IF;
    IF p_period_end IS NULL OR p_period_end <> (date_trunc('month', p_period_end) + INTERVAL '1 month - 1 day')::DATE THEN
        RAISE EXCEPTION 'A period ends on the last day of a month.' USING ERRCODE = '22023';
    END IF;
    IF p_period_end > CURRENT_DATE THEN
        RAISE EXCEPTION 'A month can be closed once it has ended, not before.' USING ERRCODE = '22023';
    END IF;
    v_starts := accounting.book_starts_on(p_book_id, p_basis_code);
    IF v_starts IS NULL THEN
        RAISE EXCEPTION 'This book is not kept on that basis.' USING ERRCODE = '22023';
    END IF;
    IF p_period_end < v_starts THEN
        RAISE EXCEPTION 'The books start on %, after that month.', v_starts USING ERRCODE = '22023';
    END IF;

    -- One step at a time per book and basis: the same lock the day lock takes.
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));

    SELECT * INTO v_last FROM accounting.period_closes c
    WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.period_end = p_period_end
    ORDER BY c.at DESC LIMIT 1;
    v_status := accounting.period_status(p_book_id, p_basis_code, p_period_end);
    v_two := accounting.approval_required(v_client);
    SELECT p.display_name INTO v_name FROM tenancy.profiles p WHERE p.id = auth.uid();

    IF v_action IN ('SUBMIT', 'CLOSE') THEN
        IF v_status = 'CLOSED' THEN
            RAISE EXCEPTION '% is already closed. Reopen it to close it again.', to_char(p_period_end, 'FMMonth YYYY') USING ERRCODE = '22023';
        END IF;
        -- Months close in order.
        v_prior := (date_trunc('month', p_period_end) - INTERVAL '1 day')::DATE;
        IF v_prior >= v_starts AND accounting.period_status(p_book_id, p_basis_code, v_prior) <> 'CLOSED' THEN
            RAISE EXCEPTION 'Close % first: months close in order.', to_char(v_prior, 'FMMonth YYYY') USING ERRCODE = '22023';
        END IF;
        v_locked := accounting.locked_through(p_book_id, p_basis_code);
        IF v_locked IS NULL OR v_locked < p_period_end THEN
            v_refusal := accounting.lock_refusal(p_book_id, p_basis_code);
            IF v_refusal IS NOT NULL THEN
                RAISE EXCEPTION '%', v_refusal USING ERRCODE = '22023';
            END IF;
        END IF;
    END IF;

    IF v_action = 'SUBMIT' THEN
        IF v_status = 'IN_REVIEW' THEN
            RAISE EXCEPTION '% is already in review.', to_char(p_period_end, 'FMMonth YYYY') USING ERRCODE = '22023';
        END IF;
        v_write := 'SUBMITTED';

    ELSIF v_action = 'RETURN' THEN
        IF v_status <> 'IN_REVIEW' THEN
            RAISE EXCEPTION 'Only a month in review can be sent back.' USING ERRCODE = '22023';
        END IF;
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the month is sent back.' USING ERRCODE = '22023';
        END IF;
        v_write := 'RETURNED';

    ELSIF v_action = 'CLOSE' THEN
        IF v_two THEN
            IF v_status <> 'IN_REVIEW' THEN
                RAISE EXCEPTION 'Maker-checker is on: submit the month for review, and a second person closes it.' USING ERRCODE = '22023';
            END IF;
            IF v_last.actor IS NOT DISTINCT FROM auth.uid() THEN
                RAISE EXCEPTION 'You submitted this month. A second person closes it.' USING ERRCODE = '42501';
            END IF;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM golden_master.certification_processes WHERE code = accounting.close_process(p_basis_code)) THEN
            RAISE EXCEPTION 'The % basis has no close certification (its code is too long to certify).', p_basis_code USING ERRCODE = '22023';
        END IF;
        IF v_locked IS NULL OR v_locked < p_period_end THEN
            v_lock := public.accounting_lock_day(p_book_id, p_basis_code, p_period_end, COALESCE(v_note, 'Month-end close'));
        END IF;
        v_cert := golden_master.certify(accounting.close_process(p_basis_code), p_book_id, p_period_end, p_period_end,
                                        COALESCE(p_figures, '{}'::jsonb), v_note, '{}'::UUID[]);
        v_cert_id := v_cert.id;
        v_write := 'CLOSED';

    ELSE -- REOPEN
        IF v_status <> 'CLOSED' THEN
            RAISE EXCEPTION 'Only a closed month can be reopened.' USING ERRCODE = '22023';
        END IF;
        IF v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the month is reopened.' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (
            SELECT 1 FROM (
                SELECT DISTINCT ON (c.period_end) c.period_end, c.action
                FROM accounting.period_closes c
                WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND c.period_end > p_period_end
                ORDER BY c.period_end, c.at DESC
            ) later WHERE later.action = 'CLOSED'
        ) THEN
            RAISE EXCEPTION 'A later month is closed. Reopen the latest closed month first.' USING ERRCODE = '22023';
        END IF;
        IF v_last.certification_id IS NOT NULL THEN
            PERFORM golden_master.revoke_certification(v_last.certification_id, v_note);
        END IF;
        v_cert_id := v_last.certification_id;
        v_write := 'REOPENED';
    END IF;

    INSERT INTO accounting.period_closes (client_id, book_id, basis_code, period_end, action, note, figures, certification_id, actor, actor_name)
    VALUES (v_client, p_book_id, p_basis_code, p_period_end, v_write, v_note,
            CASE WHEN v_write IN ('SUBMITTED', 'CLOSED') THEN COALESCE(p_figures, '{}'::jsonb) ELSE '{}'::jsonb END,
            v_cert_id, auth.uid(), v_name);

    RETURN jsonb_build_object(
        'periodEnd', p_period_end,
        'status', accounting.period_status(p_book_id, p_basis_code, p_period_end),
        'lockedThrough', accounting.locked_through(p_book_id, p_basis_code),
        'postedEntries', COALESCE((v_lock ->> 'postedEntries')::INTEGER, 0),
        'certificationId', CASE WHEN v_write = 'CLOSED' THEN v_cert_id END,
        'knowledgeAt', CASE WHEN v_write = 'CLOSED' THEN v_cert.knowledge_at END
    );
END;
$function$;

NOTIFY pgrst, 'reload schema';

-- Email notices are on unless a client turned them off, and a person is emailed when the
-- support team or the support agent answers their request.
--
-- Until now a client had no email notices until someone ticked the box in Notices. Now:
--   * ops.notification_settings.email_enabled defaults to TRUE, and a client with no row counts
--     as on. A client that saved a row, on or off, keeps what it chose.
--   * Clients with no row get one now, so Notices shows the tick as set.
--   * Email still needs RESEND_API_KEY and NOTIFY_EMAIL_FROM on the worker; without them the
--     send is skipped and the job says why.
--
-- Support: a message from STAFF or the AGENT on a request writes one SUPPORT_REPLY event for the
-- person who asked and queues notify.deliver. The email names the request and who answered and
-- carries the reply itself (plain text, and the checked HTML when there is one). Messages from the
-- person themselves send nothing.

ALTER TABLE ops.notification_settings ALTER COLUMN email_enabled SET DEFAULT TRUE;

INSERT INTO ops.notification_settings (client_id, email_enabled, updated_at)
SELECT c.id, TRUE, NOW() FROM tenancy.clients AS c
WHERE NOT EXISTS (SELECT 1 FROM ops.notification_settings AS s WHERE s.client_id = c.id);

-- A missing row is on.
CREATE OR REPLACE FUNCTION public.notification_settings_get()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := ops.notification_client();
    v_row ops.notification_settings;
BEGIN
    SELECT * INTO v_row FROM ops.notification_settings WHERE client_id = v_client;
    RETURN jsonb_build_object(
        'client_id', v_client,
        'email_enabled', COALESCE(v_row.email_enabled, TRUE),
        'slack_configured', v_row.slack_webhook_url IS NOT NULL,
        'can_manage', ops.workflow_can(v_client, 'workflow.manage'),
        'updated_at', v_row.updated_at,
        'sent_last_7_days', (
            SELECT count(*) FROM ops.notification_deliveries AS d
            JOIN ops.activity_events AS e ON e.id = d.event_id
            WHERE e.client_id = v_client AND d.status = 'SENT' AND d.created_at > NOW() - INTERVAL '7 days'
        ),
        'failed_last_7_days', (
            SELECT count(*) FROM ops.notification_deliveries AS d
            JOIN ops.activity_events AS e ON e.id = d.event_id
            WHERE e.client_id = v_client AND d.status = 'FAILED' AND d.created_at > NOW() - INTERVAL '7 days'
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION ops.notification_queue(p_event_id UUID, p_client_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
BEGIN
    IF COALESCE((SELECT email_enabled OR slack_webhook_url IS NOT NULL FROM ops.notification_settings WHERE client_id = p_client_id), TRUE) THEN
        INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key)
        VALUES (p_client_id, 'notify.deliver', jsonb_build_object('eventId', p_event_id), 3, 'notify:' || p_event_id::text)
        ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING;
    END IF;
END;
$$;

-- As in 20261122150000, with a missing settings row counting as email on.
CREATE OR REPLACE FUNCTION public.job_run_notify_collect(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_event ops.activity_events;
    v_settings ops.notification_settings;
BEGIN
    SELECT * INTO v_event FROM ops.activity_events WHERE id = p_event_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_settings FROM ops.notification_settings WHERE client_id = v_event.client_id;
    IF NOT ops.workflow_notice_open(v_event.subject_type, v_event.subject_id) THEN
        RETURN jsonb_build_object('stale', TRUE);
    END IF;
    RETURN jsonb_build_object(
        'eventId', v_event.id,
        'clientId', v_event.client_id,
        'kind', v_event.kind,
        'summary', v_event.summary,
        'href', v_event.payload ->> 'href',
        'message', v_event.payload ->> 'message',
        'messageHtml', v_event.payload ->> 'messageHtml',
        'emailEnabled', COALESCE(v_settings.email_enabled, TRUE),
        'slackWebhookUrl', v_settings.slack_webhook_url,
        'slackSent', EXISTS (
            SELECT 1 FROM ops.notification_deliveries AS d
            WHERE d.event_id = v_event.id AND d.channel = 'SLACK' AND d.status = 'SENT'
        ),
        'recipients', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('userId', u.id, 'email', u.email, 'name', p.display_name) ORDER BY u.email)
            FROM unnest(v_event.recipients) AS r(user_id)
            JOIN auth.users AS u ON u.id = r.user_id
            LEFT JOIN tenancy.profiles AS p ON p.id = u.id
            WHERE u.email IS NOT NULL
              AND NOT EXISTS (
                  SELECT 1 FROM ops.notification_deliveries AS d
                  WHERE d.event_id = v_event.id AND d.channel = 'EMAIL' AND d.recipient = u.email AND d.status = 'SENT'
              )
        ), '[]'::jsonb)
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- Support: tell the person when it is their turn
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION ops.support_message_notice()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_request ops.support_requests;
    v_event UUID;
BEGIN
    IF NEW.author_kind NOT IN ('STAFF', 'AGENT') THEN
        RETURN NEW;
    END IF;
    SELECT * INTO v_request FROM ops.support_requests WHERE id = NEW.request_id;
    IF NOT FOUND OR v_request.requested_by IS NULL OR v_request.requested_by IS NOT DISTINCT FROM NEW.author_id THEN
        RETURN NEW;
    END IF;
    -- Only someone still active in the client is told.
    IF NOT EXISTS (SELECT 1 FROM tenancy.client_users AS cu WHERE cu.client_id = v_request.client_id AND cu.user_id = v_request.requested_by) THEN
        RETURN NEW;
    END IF;
    INSERT INTO ops.activity_events (client_id, kind, subject_type, subject_id, subject_code, summary, payload, actor_id, recipients)
    VALUES (
        v_request.client_id, 'SUPPORT_REPLY', 'SUPPORT', v_request.id, left(v_request.title, 100),
        left(format('%s answered your support request "%s"', CASE NEW.author_kind WHEN 'AGENT' THEN 'The support assistant' ELSE 'The support team' END, v_request.title), 500),
        jsonb_build_object('href', '/support?request=' || v_request.id, 'messageId', NEW.id, 'message', left(NEW.body, 20000), 'messageHtml', left(NEW.body_html, 40000)),
        NEW.author_id, ARRAY[v_request.requested_by]
    )
    RETURNING id INTO v_event;
    PERFORM ops.notification_queue(v_event, v_request.client_id);
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    -- A notice that cannot be written must never lose the reply.
    RAISE WARNING 'support notice not written: %', SQLERRM;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS support_message_notice ON ops.support_messages;
CREATE TRIGGER support_message_notice
    AFTER INSERT ON ops.support_messages
    FOR EACH ROW EXECUTE FUNCTION ops.support_message_notice();

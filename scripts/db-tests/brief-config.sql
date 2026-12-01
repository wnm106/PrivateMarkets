-- A client's own brief personas and focus areas: each client reads only its own rows,
-- a row that is not hidden must be complete, and a hidden persona is passed over.
-- Run by scripts/db-tests/brief-config.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261201180000_brief_client_config.sql.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_role UUID;
    v_rows JSONB;
    v_failed BOOLEAN;
    v_got JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'BC_A', 'Client A'), (v_b, 'BC_B', 'Client B');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'bc-a@example.test');
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'BC_PM', 'PM') RETURNING id INTO v_role;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_user, v_role);

    INSERT INTO ops.brief_personas (client_id, persona_code, name, audience, description, voice, window_days, domains, themes, focus)
    VALUES (v_a, 'MANDATE_PM', 'Mandate PM', 'a mandate PM', 'Allocation against targets.', 'Lead with bands.', 7,
            ARRAY['FUND'], '[{"label":"Allocation","domains":["FUND"],"ask":"Each sleeve against its band."}]', '[{"area":"TARGETS","pinned":true}]');
    INSERT INTO ops.brief_personas (client_id, persona_code, is_hidden) VALUES (v_a, 'RISK', TRUE);
    INSERT INTO ops.brief_focus_areas (client_id, area_code, name, description, surface_tabs, sections, domains, min_change_pct, min_change_points, compare, passes)
    VALUES (v_a, 'TARGETS', 'Allocation against targets', 'Each sleeve against its band.', ARRAY['allocation'], ARRAY[]::TEXT[], ARRAY['FUND'], 2, 0.5, ARRAY['WINDOW'], ARRAY[]::TEXT[]);
    INSERT INTO ops.brief_focus_areas (client_id, area_code, is_hidden) VALUES (v_b, 'CLO_DRIFT', TRUE);

    -- Each client reads its own rows.
    v_rows := ops.brief_config_rows(v_a);
    IF jsonb_array_length(v_rows -> 'personas') <> 2 OR jsonb_array_length(v_rows -> 'focusAreas') <> 1 THEN
        RAISE EXCEPTION 'client A should read 2 personas and 1 area, got %', v_rows;
    END IF;
    IF (v_rows -> 'focusAreas' -> 0 ->> 'minChangePct')::NUMERIC <> 2 OR v_rows -> 'focusAreas' -> 0 -> 'passes' <> '[]'::JSONB THEN
        RAISE EXCEPTION 'client A''s area came back wrong: %', v_rows -> 'focusAreas';
    END IF;
    v_rows := ops.brief_config_rows(v_b);
    IF jsonb_array_length(v_rows -> 'personas') <> 0 OR (v_rows -> 'focusAreas' -> 0 ->> 'code') <> 'CLO_DRIFT' THEN
        RAISE EXCEPTION 'client B should read only its hidden area, got %', v_rows;
    END IF;
    RAISE NOTICE 'ok: each client reads its own rows';

    -- A row that is not hidden needs its content; a hidden one does not.
    v_failed := FALSE;
    BEGIN INSERT INTO ops.brief_personas (client_id, persona_code, name) VALUES (v_b, 'HALF_DONE', 'Half done');
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an incomplete persona was saved'; END IF;
    v_failed := FALSE;
    BEGIN INSERT INTO ops.brief_focus_areas (client_id, area_code, is_hidden, passes) VALUES (v_b, 'ODD', TRUE, ARRAY['NOT_A_PASS']);
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an unknown pass was saved'; END IF;
    RAISE NOTICE 'ok: incomplete rows are refused';

    -- The person's own choice wins over the role default.
    INSERT INTO ops.brief_persona_defaults (client_id, role_id, persona) VALUES (v_a, v_role, 'MANDATE_PM');
    INSERT INTO ops.assistant_settings (user_id, client_id, brief_persona) VALUES (v_user, v_a, 'OPERATIONS');
    v_got := ops.brief_persona_for(v_user, v_a);
    IF v_got ->> 'persona' <> 'OPERATIONS' OR v_got ->> 'source' <> 'PERSON' THEN
        RAISE EXCEPTION 'the person''s choice should win, got %', v_got;
    END IF;

    -- A choice of a persona the client hid falls to the role default.
    UPDATE ops.assistant_settings SET brief_persona = 'RISK' WHERE user_id = v_user AND client_id = v_a;
    v_got := ops.brief_persona_for(v_user, v_a);
    IF v_got ->> 'persona' <> 'MANDATE_PM' OR v_got ->> 'source' <> 'ROLE' THEN
        RAISE EXCEPTION 'a hidden choice should fall to the role default, got %', v_got;
    END IF;

    -- A hidden role default falls to the client default, then EXECUTIVE.
    UPDATE ops.brief_persona_defaults SET persona = 'RISK' WHERE client_id = v_a AND role_id = v_role;
    v_got := ops.brief_persona_for(v_user, v_a);
    IF v_got ->> 'persona' <> 'EXECUTIVE' OR v_got ->> 'source' <> 'DEFAULT' THEN
        RAISE EXCEPTION 'a hidden role default should fall through, got %', v_got;
    END IF;
    RAISE NOTICE 'ok: the persona that applies passes over hidden ones';

    -- The tables are reached only through the functions.
    PERFORM set_config('request.jwt.claim.sub', v_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::TEXT, TRUE);
    SET LOCAL ROLE authenticated;
    v_failed := FALSE;
    BEGIN PERFORM 1 FROM ops.brief_personas LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN
        IF EXISTS (SELECT 1 FROM ops.brief_personas) THEN RAISE EXCEPTION 'a signed-in member read brief personas directly'; END IF;
    END IF;
    RESET ROLE;
    RAISE NOTICE 'ok: no direct reads';
END;
$$;
ROLLBACK;

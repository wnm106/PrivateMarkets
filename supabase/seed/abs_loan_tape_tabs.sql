-- ============================================================================
-- The deal record's Collateral tab for a deal backed by a mortgage loan tape.
--
-- A deal whose DEAL_COLLATERAL_TYPE is COLLATERAL_RESI_MORTGAGE_LOAN or COLLATERAL_CRE_LOAN shows
-- the Collateral tab (panel collateral): the tape's totals, weighted averages, strata and loans.
-- There is no Borrowing base tab: a securitization is not tested against an advance rate.
--
-- Needs migration 20270620100000_abs_loan_tapes. Safe to run again.
-- Run: psql "$DATABASE_URL" -f supabase/seed/abs_loan_tape_tabs.sql
-- ============================================================================

DO $$
DECLARE
    v_surface uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'COLLATERAL_RESI_MORTGAGE_LOAN') THEN
        RAISE EXCEPTION 'Apply migration 20270620100000_abs_loan_tapes first';
    END IF;
    SELECT id INTO v_surface FROM public.surface_definitions WHERE surface_code = 'DEAL_PIPELINE';
    IF v_surface IS NULL THEN
        RAISE NOTICE 'No DEAL_PIPELINE surface; the loan tape tabs are not registered';
        RETURN;
    END IF;

    INSERT INTO public.surface_experiences (surface_id, experience_code, experience_name, description, is_baseline, qualification_priority, display_order, applicability_rules)
    SELECT v_surface, e.code, e.name, e.description, FALSE, 10, e.ord,
           jsonb_build_object('logic', 'AND', 'conditions', jsonb_build_array(jsonb_build_object('attributeCode', 'DEAL_COLLATERAL_TYPE', 'operator', 'equals', 'value', e.collateral)))
    FROM (VALUES
        ('RESI_MORTGAGE_LOAN_COLLATERAL', 'Residential mortgage loan collateral', 'A deal backed by a tape of residential mortgage loans: an RMBS or a whole-loan SPV.', 'COLLATERAL_RESI_MORTGAGE_LOAN', 23),
        ('CRE_LOAN_COLLATERAL', 'Commercial mortgage loan collateral', 'A deal backed by a tape of commercial mortgage loans: a CMBS or a CRE CLO.', 'COLLATERAL_CRE_LOAN', 24)
    ) AS e(code, name, description, collateral, ord)
    ON CONFLICT (surface_id, experience_code) DO UPDATE SET
        experience_name = EXCLUDED.experience_name, description = EXCLUDED.description,
        applicability_rules = EXCLUDED.applicability_rules, is_active = TRUE, updated_at = now();

    INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
    VALUES (v_surface, 'COLLATERAL', 'Collateral', 'Only on a deal that lends against collateral: the pool, its strata and every record in it.', 10, 'when_qualified')
    ON CONFLICT (surface_id, slot_code) DO NOTHING;

    CREATE TEMP TABLE t_tape_variant (variant_code text, variant_name text, description text, experience_code text) ON COMMIT DROP;
    INSERT INTO t_tape_variant VALUES
        ('RESI_MORTGAGE_LOANS', 'Residential loan tape', 'The tape by lien, documentation, occupancy, state and pay status, with FICO, LTV and DTI, and every loan.', 'RESI_MORTGAGE_LOAN_COLLATERAL'),
        ('CRE_LOANS', 'Commercial loan tape', 'The tape by property type, state, rate type and pay status, with LTV, DSCR and debt yield, and every loan.', 'CRE_LOAN_COLLATERAL');
    INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
    SELECT sl.id, t.variant_code, t.variant_name, t.description, 10
    FROM t_tape_variant t JOIN public.surface_page_slots sl ON sl.surface_id = v_surface AND sl.slot_code = 'COLLATERAL'
    ON CONFLICT (slot_id, variant_code) DO UPDATE SET variant_name = EXCLUDED.variant_name, description = EXCLUDED.description, is_active = TRUE, updated_at = now();
    INSERT INTO public.surface_variant_requirements (variant_id, experience_id)
    SELECT v.id, e.id
    FROM t_tape_variant t
    JOIN public.surface_page_slots sl ON sl.surface_id = v_surface AND sl.slot_code = 'COLLATERAL'
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.variant_code
    JOIN public.surface_experiences e ON e.surface_id = v_surface AND e.experience_code = t.experience_code
    WHERE NOT EXISTS (SELECT 1 FROM public.surface_variant_requirements x WHERE x.variant_id = v.id AND x.experience_id = e.id);
    INSERT INTO public.surface_components (surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key)
    SELECT v_surface, sl.id, v.id, e.id, 'COLLATERAL_' || t.variant_code, t.variant_name, t.description, 1, 'collateral'
    FROM t_tape_variant t
    JOIN public.surface_page_slots sl ON sl.surface_id = v_surface AND sl.slot_code = 'COLLATERAL'
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.variant_code
    JOIN public.surface_experiences e ON e.surface_id = v_surface AND e.experience_code = t.experience_code
    ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE SET
        slot_id = EXCLUDED.slot_id, variant_id = EXCLUDED.variant_id, experience_id = EXCLUDED.experience_id,
        component_name = EXCLUDED.component_name, description = EXCLUDED.description, panel_key = EXCLUDED.panel_key,
        is_active = TRUE, updated_at = now();
END $$;

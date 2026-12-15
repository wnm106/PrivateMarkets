-- One read for the investor surface's KYC tabs and ribbon (docs/INVESTOR_KYC_AML.md,
-- build step 3): the risk score, where the investor stands, and the parts of its
-- client's AML policy the screens draw with (ownership thresholds, review notice,
-- approvals). Every figure comes from kyc.assess_risk and kyc.investor_standing;
-- this adds nothing of its own.
--
-- Security invoker: a caller without kyc.read sees no restricted values, so the
-- score and standing read only what that caller may read.

CREATE OR REPLACE FUNCTION public.kyc_investor_overview(p_investor UUID, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT jsonb_build_object(
        'risk', kyc.assess_risk(p_investor, p_as_of, p_knowledge),
        'standing', kyc.investor_standing(p_investor, NULL, p_as_of, p_knowledge),
        'policy', (
            SELECT jsonb_build_object(
                'uboThresholdPct', p.ubo_threshold_pct,
                'highRiskUboThresholdPct', p.high_risk_ubo_threshold_pct,
                'reviewNoticeDays', p.review_notice_days,
                'refreshMonths', p.refresh_months,
                'approvalsByRating', p.approvals_by_rating,
                'approvalsByHitList', p.approvals_by_hit_list,
                'dueLevelByRating', p.due_level_by_rating,
                'defaultScreeningProvider', p.default_screening_provider)
            FROM kyc.policies AS p
            WHERE p.client_id = kyc.client_of(p_investor)
        )
    );
$$;

REVOKE ALL ON FUNCTION public.kyc_investor_overview(UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kyc_investor_overview(UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

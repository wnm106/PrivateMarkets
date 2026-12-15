-- Data quality rules for investor KYC (docs/INVESTOR_KYC_AML.md 4.7). Shared rules
-- (no client): each client sees their failures on Data quality, and can keep its own copy.
-- Each expression is in the Data quality rule language (one record's own values, joined by
-- AND / OR) and is true for a record that fails. KYC attributes are restricted to kyc.read,
-- so only someone who may read KYC sees these failures.
--
-- Not here, because the rule language reads one record's own values and these need another
-- record's (the investor's standing, its owners): a commitment to an investor not Cleared, a
-- call or distribution dated inside a hold, a fund-level call with no allocation for a held
-- investor, ownership under 100% on a cleared investor, a beneficial owner not screened within
-- the refresh period. The hold refuses new held links outright; the KYC register and the
-- Review queue show the rest per investor.
--
-- Re-runnable: a rule already present is brought up to date.

DROP TABLE IF EXISTS t_kyc_dq;
CREATE TEMP TABLE t_kyc_dq (code TEXT, name TEXT, domain TEXT, kind TEXT, severity TEXT, expression TEXT, description TEXT);

INSERT INTO t_kyc_dq VALUES
(
    'KYC_EVIDENCE_EXPIRED', 'Verified KYC evidence has expired', 'KYC_REQUIREMENT', 'TIMELINESS', 'HIGH',
    $$KYCREQ_STATUS IN ('VERIFIED') AND KYCREQ_EXPIRES_ON < CURRENT_DATE$$,
    'Verified KYC evidence past its expiry date: it no longer counts as met. Ask the investor for a fresh copy. Evidence expiring within 30 days is on the investors Review queue.'
),
(
    'KYC_REVIEW_PAST', 'KYC cleared but its next review has passed', 'INVESTOR', 'TIMELINESS', 'HIGH',
    $$INVESTOR_KYC_STATUS IN ('CLEARED', 'REFRESH_DUE') AND INVESTOR_KYC_NEXT_REVIEW < CURRENT_DATE$$,
    'The investor''s KYC status is Cleared (or already marked Refresh due) and its next review date has passed. The KYC refresh workflow opens a periodic refresh case.'
),
(
    'KYC_CLEARED_NO_NEXT_REVIEW', 'KYC cleared with no next review date', 'INVESTOR', 'COMPLETENESS', 'MEDIUM',
    $$INVESTOR_KYC_STATUS IN ('CLEARED') AND INVESTOR_KYC_NEXT_REVIEW IS NULL$$,
    'A cleared investor with no next review date never comes due for refresh. An approved case sets it from the policy''s refresh months for the rating.'
),
(
    'KYC_CLEARED_NO_RATING', 'KYC cleared with no risk rating', 'INVESTOR', 'COMPLETENESS', 'MEDIUM',
    $$INVESTOR_KYC_STATUS IN ('CLEARED') AND INVESTOR_RISK_RATING IS NULL$$,
    'A cleared investor with no approved AML risk rating. The rating sets the refresh period and how many approvers a case needs.'
),
(
    'KYC_PARTY_NOT_VERIFIED', 'KYC party identity not verified', 'KYC_PARTY', 'COMPLETENESS', 'MEDIUM',
    $$KYCPARTY_VERIFIED IS NULL OR KYCPARTY_VERIFIED IN ('NOT_VERIFIED')$$,
    'An owner, controller, director or signatory whose identity has not been verified electronically or from a document.'
),
(
    'KYC_PARTY_ID_EXPIRED', 'KYC party identity document has expired', 'KYC_PARTY', 'TIMELINESS', 'MEDIUM',
    $$KYCPARTY_ID_EXPIRES_ON < CURRENT_DATE$$,
    'The identity document a party was verified from has expired. Ask for a current one at the next refresh.'
);

UPDATE data_quality.dq_rules AS r
SET rule_name = t.name, domain_code = t.domain, rule_type = t.kind, rule_severity = t.severity,
    rule_expression = t.expression, rule_description = t.description, updated_at = NOW()
FROM t_kyc_dq AS t
WHERE r.client_id IS NULL AND r.rule_code = t.code;

INSERT INTO data_quality.dq_rules (rule_code, rule_name, domain_code, rule_type, rule_severity, rule_expression, rule_description, is_active)
SELECT t.code, t.name, t.domain, t.kind, t.severity, t.expression, t.description, TRUE
FROM t_kyc_dq AS t
WHERE NOT EXISTS (SELECT 1 FROM data_quality.dq_rules AS r WHERE r.client_id IS NULL AND r.rule_code = t.code);

DROP TABLE t_kyc_dq;

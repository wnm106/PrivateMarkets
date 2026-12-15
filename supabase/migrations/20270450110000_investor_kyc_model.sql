-- Investor KYC and AML: the record types, lists, fields, links and document
-- types (docs/INVESTOR_KYC_AML.md, sections 3.1 to 3.5), the client policy
-- tables in a new kyc schema (3.6), and the two database interpreters every
-- screen, workflow step, rule and the assistant read: kyc.assess_risk (the
-- risk score) and kyc.investor_standing (where an investor stands). Build
-- step 2 of section 11.
--
-- Records are not created here. A client's policy, requirement rules, risk
-- factors and country risk, and the sample cases, parties and screenings, are
-- seed rows (supabase/seed/investor_kyc_policy.sql, investor_kyc_sample.sql).
--
--   KYC_CASE          one due diligence review of one investor
--   KYC_REQUIREMENT   one item a case must meet, with its evidence and expiry
--   KYC_PARTY         a person or entity that owns, controls or acts for an investor
--   KYC_PARTY_ROLE    one party's role in one investor, with its direct ownership
--   SCREENING_RESULT  one screening of one name by one provider
--   SCREENING_HIT     one potential match a screening returned, and its disposition
--   AML_ALERT         one flag on an investor's money movement
--
-- Every value on these records is readable only by holders of kyc.read in
-- the record's client (attribute_register.restricted_permission, from
-- 20261130120000_restricted_attributes.sql). A party's date of birth, address,
-- ID number and tax id need kyc.pii.read, and the SAR fields kyc.sar.
--
-- INVESTOR_KYC_STATUS gains Rejected and On hold. Its hand edits end in step 5,
-- when a case decision becomes its only writer.

-- ============================================================
-- 1. Record types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('KYC_CASE', 'KYC Case', 'One due diligence review of one investor: why it was opened, its risk rating, what it required, the decision and who made it'),
    ('KYC_REQUIREMENT', 'KYC Requirement', 'One item a KYC case must meet, such as a certified passport of each beneficial owner, with its status, evidence and when the evidence expires'),
    ('KYC_PARTY', 'KYC Party', 'A natural person or legal entity that owns, controls or acts for an investor'),
    ('KYC_PARTY_ROLE', 'KYC Party Role', 'One party''s role in one investor: owner with a share, controller, director, trustee, signatory'),
    ('SCREENING_RESULT', 'Screening Result', 'One screening of one name (an investor or a party) by one provider at one time'),
    ('SCREENING_HIT', 'Screening Hit', 'One potential match a screening returned, and how it was disposed of'),
    ('AML_ALERT', 'AML Alert', 'One flag raised on an investor''s money movement or a change to it, and what was decided')
ON CONFLICT (domain_code) DO UPDATE SET domain_name = EXCLUDED.domain_name, description = EXCLUDED.description;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = 'INVESTOR',
    is_core = FALSE,
    updated_at = NOW()
FROM (VALUES
    ('KYC_CASE', 60), ('KYC_REQUIREMENT', 61), ('KYC_PARTY', 62), ('KYC_PARTY_ROLE', 63),
    ('SCREENING_RESULT', 64), ('SCREENING_HIT', 65), ('AML_ALERT', 66)
) AS v(domain_code, display_order)
JOIN metadata_register.domain_groups g ON g.group_code = 'FUNDS'
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('INVESTOR_RISK_RATING', 'AML Risk Rating', 'INVESTOR', 'An investor''s money-laundering risk rating'),
    ('INVESTOR_LEGAL_FORM', 'Legal Form', 'INVESTOR', 'What kind of person or body the investor is in law'),
    ('FATCA_CLASS', 'FATCA Classification', 'INVESTOR', 'The investor''s classification under FATCA'),
    ('CRS_CLASS', 'CRS Classification', 'INVESTOR', 'The investor''s classification under the Common Reporting Standard'),
    ('INVESTOR_ELIGIBILITY', 'Investor Eligibility', 'INVESTOR', 'The investor tests the investor meets'),
    ('KYC_PERFORMED_BY', 'KYC Performed By', 'FUND', 'Who runs KYC on a fund''s investors'),
    ('KYC_CASE_TYPE', 'KYC Case Type', 'KYC_CASE', 'Why a KYC case was opened'),
    ('KYC_CASE_TRIGGER', 'KYC Case Trigger', 'KYC_CASE', 'The event that opened a trigger-event case'),
    ('KYC_CASE_STATUS', 'KYC Case Status', 'KYC_CASE', 'Where a KYC case stands'),
    ('KYC_DUE_LEVEL', 'Due Diligence Level', 'KYC_CASE', 'How much due diligence a case requires'),
    ('KYC_REQUIREMENT_TYPE', 'KYC Requirement', 'KYC_REQUIREMENT', 'What a requirement asks for'),
    ('KYC_REQUIREMENT_STATUS', 'KYC Requirement Status', 'KYC_REQUIREMENT', 'Where a requirement stands'),
    ('KYC_PARTY_KIND', 'Party Kind', 'KYC_PARTY', 'A natural person or a legal entity'),
    ('KYC_ID_TYPE', 'ID Type', 'KYC_PARTY', 'The document that identifies a party'),
    ('PEP_CLASS', 'PEP Class', 'KYC_PARTY', 'Whether a party is a politically exposed person, and which kind'),
    ('KYC_VERIFICATION', 'Identity Verification', 'KYC_PARTY', 'How a party''s identity was verified'),
    ('KYC_ROLE_TYPE', 'KYC Role', 'KYC_PARTY_ROLE', 'A party''s role in an investor'),
    ('SCREENING_PROVIDER', 'Screening Provider', 'SCREENING_RESULT', 'Who screened the name'),
    ('SCREENING_LIST_TYPE', 'Screening List Type', 'SCREENING_RESULT', 'The kind of list a name is screened against'),
    ('SCREENING_KIND', 'Screening Kind', 'SCREENING_RESULT', 'Why the screening ran'),
    ('SCREENING_OUTCOME', 'Screening Outcome', 'SCREENING_RESULT', 'What a screening found, once its hits are decided'),
    ('SCREENING_DISPOSITION', 'Hit Disposition', 'SCREENING_HIT', 'How a potential match was decided'),
    ('AML_ALERT_TYPE', 'AML Alert Type', 'AML_ALERT', 'What an AML alert flags'),
    ('AML_ALERT_STATUS', 'AML Alert Status', 'AML_ALERT', 'Where an AML alert stands')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('INVESTOR_KYC_STATUS', 'REJECTED', 'Rejected', 5, '["Declined","Refused"]'),
    ('INVESTOR_KYC_STATUS', 'ON_HOLD', 'On hold', 6, '["Frozen","Blocked","Suspended"]'),

    ('INVESTOR_RISK_RATING', 'LOW', 'Low', 1, '["L","Standard risk"]'),
    ('INVESTOR_RISK_RATING', 'MEDIUM', 'Medium', 2, '["M","Moderate"]'),
    ('INVESTOR_RISK_RATING', 'HIGH', 'High', 3, '["H","Enhanced"]'),
    ('INVESTOR_RISK_RATING', 'PROHIBITED', 'Prohibited', 4, '["Unacceptable"]'),

    ('INVESTOR_LEGAL_FORM', 'NATURAL_PERSON', 'Natural person', 1, '["Individual"]'),
    ('INVESTOR_LEGAL_FORM', 'CORPORATION', 'Corporation', 2, '["Company","Ltd","Inc"]'),
    ('INVESTOR_LEGAL_FORM', 'LLC', 'Limited liability company', 3, '["LLC"]'),
    ('INVESTOR_LEGAL_FORM', 'PARTNERSHIP', 'Partnership', 4, '["LP","Limited partnership"]'),
    ('INVESTOR_LEGAL_FORM', 'TRUST', 'Trust', 5, '[]'),
    ('INVESTOR_LEGAL_FORM', 'FOUNDATION', 'Foundation', 6, '[]'),
    ('INVESTOR_LEGAL_FORM', 'PENSION_PLAN', 'Pension plan', 7, '["Pension fund","Retirement plan"]'),
    ('INVESTOR_LEGAL_FORM', 'SOVEREIGN', 'Sovereign body', 8, '["Sovereign wealth fund","Government"]'),
    ('INVESTOR_LEGAL_FORM', 'FUND', 'Fund', 9, '["Fund of funds","Investment fund"]'),

    ('FATCA_CLASS', 'US_PERSON', 'US person', 1, '["Specified US person"]'),
    ('FATCA_CLASS', 'PARTICIPATING_FFI', 'Participating FFI', 2, '["PFFI"]'),
    ('FATCA_CLASS', 'DEEMED_COMPLIANT_FFI', 'Deemed-compliant FFI', 3, '[]'),
    ('FATCA_CLASS', 'ACTIVE_NFFE', 'Active NFFE', 4, '[]'),
    ('FATCA_CLASS', 'PASSIVE_NFFE', 'Passive NFFE', 5, '[]'),
    ('FATCA_CLASS', 'EXEMPT_BENEFICIAL_OWNER', 'Exempt beneficial owner', 6, '["Exempt BO"]'),
    ('FATCA_CLASS', 'NON_US_INDIVIDUAL', 'Non-US individual', 7, '[]'),

    ('CRS_CLASS', 'FINANCIAL_INSTITUTION', 'Financial institution', 1, '["FI"]'),
    ('CRS_CLASS', 'ACTIVE_NFE', 'Active NFE', 2, '[]'),
    ('CRS_CLASS', 'PASSIVE_NFE', 'Passive NFE', 3, '[]'),
    ('CRS_CLASS', 'INDIVIDUAL', 'Individual', 4, '[]'),

    ('INVESTOR_ELIGIBILITY', 'ACCREDITED', 'Accredited investor', 1, '["AI","Reg D accredited"]'),
    ('INVESTOR_ELIGIBILITY', 'QUALIFIED_PURCHASER', 'Qualified purchaser', 2, '["QP"]'),
    ('INVESTOR_ELIGIBILITY', 'QUALIFIED_CLIENT', 'Qualified client', 3, '["QC"]'),
    ('INVESTOR_ELIGIBILITY', 'PROFESSIONAL', 'Professional investor', 4, '["Professional client"]'),

    ('KYC_PERFORMED_BY', 'MANAGER', 'Manager', 1, '["In house","GP"]'),
    ('KYC_PERFORMED_BY', 'ADMINISTRATOR', 'Administrator', 2, '["Fund administrator","Admin"]'),

    ('KYC_CASE_TYPE', 'ONBOARDING', 'Onboarding', 1, '["New investor"]'),
    ('KYC_CASE_TYPE', 'PERIODIC_REFRESH', 'Periodic refresh', 2, '["Refresh","Periodic review","Renewal"]'),
    ('KYC_CASE_TYPE', 'TRIGGER_EVENT', 'Trigger event', 3, '["Event-driven review"]'),
    ('KYC_CASE_TYPE', 'NEW_SUBSCRIPTION', 'New subscription', 4, '["Subscription"]'),
    ('KYC_CASE_TYPE', 'ADMINISTRATOR_REPORT', 'Administrator report', 5, '["Admin report"]'),

    ('KYC_CASE_TRIGGER', 'OWNERSHIP_CHANGE', 'Change of ownership', 1, '[]'),
    ('KYC_CASE_TRIGGER', 'SCREENING_MATCH', 'Screening match', 2, '[]'),
    ('KYC_CASE_TRIGGER', 'ADVERSE_MEDIA', 'Adverse media', 3, '[]'),
    ('KYC_CASE_TRIGGER', 'TRANSFER_OF_INTEREST', 'Transfer of interest', 4, '[]'),
    ('KYC_CASE_TRIGGER', 'BANK_DETAILS_CHANGE', 'Change of bank details', 5, '[]'),
    ('KYC_CASE_TRIGGER', 'REGULATOR_REQUEST', 'Regulator request', 6, '[]'),
    ('KYC_CASE_TRIGGER', 'OTHER', 'Other', 7, '[]'),

    ('KYC_CASE_STATUS', 'OPEN', 'Open', 1, '[]'),
    ('KYC_CASE_STATUS', 'AWAITING_INVESTOR', 'Awaiting investor', 2, '["Pending documents"]'),
    ('KYC_CASE_STATUS', 'IN_REVIEW', 'In review', 3, '[]'),
    ('KYC_CASE_STATUS', 'AWAITING_APPROVAL', 'Awaiting approval', 4, '[]'),
    ('KYC_CASE_STATUS', 'APPROVED', 'Approved', 5, '["Cleared","Complete"]'),
    ('KYC_CASE_STATUS', 'APPROVED_WITH_CONDITIONS', 'Approved with conditions', 6, '[]'),
    ('KYC_CASE_STATUS', 'REJECTED', 'Rejected', 7, '["Declined"]'),
    ('KYC_CASE_STATUS', 'WITHDRAWN', 'Withdrawn', 8, '["Cancelled"]'),

    ('KYC_DUE_LEVEL', 'SIMPLIFIED', 'Simplified', 1, '["SDD"]'),
    ('KYC_DUE_LEVEL', 'STANDARD', 'Standard', 2, '["CDD"]'),
    ('KYC_DUE_LEVEL', 'ENHANCED', 'Enhanced', 3, '["EDD"]'),

    ('KYC_REQUIREMENT_TYPE', 'CERTIFIED_ID', 'Certified ID', 1, '["Passport","Certified passport"]'),
    ('KYC_REQUIREMENT_TYPE', 'PROOF_OF_ADDRESS', 'Proof of address', 2, '["Utility bill"]'),
    ('KYC_REQUIREMENT_TYPE', 'CERT_OF_INCORPORATION', 'Certificate of incorporation', 3, '["Certificate of formation"]'),
    ('KYC_REQUIREMENT_TYPE', 'REGISTER_OF_MEMBERS', 'Register of members', 4, '["Shareholder register"]'),
    ('KYC_REQUIREMENT_TYPE', 'REGISTER_OF_DIRECTORS', 'Register of directors', 5, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'TRUST_DEED', 'Trust deed', 6, '["Trust instrument"]'),
    ('KYC_REQUIREMENT_TYPE', 'OWNERSHIP_CHART', 'Ownership chart', 7, '["Structure chart"]'),
    ('KYC_REQUIREMENT_TYPE', 'SIGNATORY_LIST', 'Authorised signatory list', 8, '["Signatory list"]'),
    ('KYC_REQUIREMENT_TYPE', 'W9', 'W-9', 9, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'W8BEN', 'W-8BEN', 10, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'W8BEN_E', 'W-8BEN-E', 11, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'CRS_SELF_CERT', 'CRS self-certification', 12, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'SOURCE_OF_WEALTH', 'Source of wealth', 13, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'SOURCE_OF_FUNDS', 'Source of funds', 14, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'ACCREDITATION_LETTER', 'Accreditation letter', 15, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'SENIOR_APPROVAL', 'Senior management approval', 16, '[]'),
    ('KYC_REQUIREMENT_TYPE', 'OTHER', 'Other', 17, '[]'),

    ('KYC_REQUIREMENT_STATUS', 'OUTSTANDING', 'Outstanding', 1, '["Requested","Missing"]'),
    ('KYC_REQUIREMENT_STATUS', 'RECEIVED', 'Received', 2, '[]'),
    ('KYC_REQUIREMENT_STATUS', 'VERIFIED', 'Verified', 3, '["Checked"]'),
    ('KYC_REQUIREMENT_STATUS', 'WAIVED', 'Waived', 4, '[]'),
    ('KYC_REQUIREMENT_STATUS', 'EXPIRED', 'Expired', 5, '[]'),
    ('KYC_REQUIREMENT_STATUS', 'REJECTED', 'Rejected', 6, '[]'),

    ('KYC_PARTY_KIND', 'NATURAL_PERSON', 'Natural person', 1, '["Individual","Person"]'),
    ('KYC_PARTY_KIND', 'LEGAL_ENTITY', 'Legal entity', 2, '["Entity","Company"]'),

    ('KYC_ID_TYPE', 'PASSPORT', 'Passport', 1, '[]'),
    ('KYC_ID_TYPE', 'NATIONAL_ID', 'National ID', 2, '["ID card"]'),
    ('KYC_ID_TYPE', 'DRIVING_LICENCE', 'Driving licence', 3, '["Driver''s license"]'),
    ('KYC_ID_TYPE', 'COMPANY_REGISTRATION', 'Company registration', 4, '[]'),

    ('PEP_CLASS', 'NOT_PEP', 'Not a PEP', 1, '["None"]'),
    ('PEP_CLASS', 'DOMESTIC', 'Domestic PEP', 2, '[]'),
    ('PEP_CLASS', 'FOREIGN', 'Foreign PEP', 3, '[]'),
    ('PEP_CLASS', 'INTERNATIONAL_ORG', 'International organisation', 4, '[]'),
    ('PEP_CLASS', 'RCA', 'Relative or close associate', 5, '["RCA"]'),

    ('KYC_VERIFICATION', 'NOT_VERIFIED', 'Not verified', 1, '[]'),
    ('KYC_VERIFICATION', 'ELECTRONIC', 'Verified electronically', 2, '["eIDV"]'),
    ('KYC_VERIFICATION', 'DOCUMENT', 'Verified by document', 3, '[]'),
    ('KYC_VERIFICATION', 'CERTIFIED_COPY', 'Verified by certified copy', 4, '[]'),

    ('KYC_ROLE_TYPE', 'OWNER', 'Owner', 1, '["Shareholder","Member","Limited partner"]'),
    ('KYC_ROLE_TYPE', 'CONTROLLER', 'Controller', 2, '["Person with significant control"]'),
    ('KYC_ROLE_TYPE', 'DIRECTOR', 'Director', 3, '["Board member"]'),
    ('KYC_ROLE_TYPE', 'SENIOR_MANAGING_OFFICIAL', 'Senior managing official', 4, '["SMO"]'),
    ('KYC_ROLE_TYPE', 'TRUSTEE', 'Trustee', 5, '[]'),
    ('KYC_ROLE_TYPE', 'SETTLOR', 'Settlor', 6, '["Grantor"]'),
    ('KYC_ROLE_TYPE', 'PROTECTOR', 'Protector', 7, '[]'),
    ('KYC_ROLE_TYPE', 'BENEFICIARY', 'Beneficiary', 8, '[]'),
    ('KYC_ROLE_TYPE', 'GENERAL_PARTNER', 'General partner', 9, '["GP"]'),
    ('KYC_ROLE_TYPE', 'SIGNATORY', 'Authorised signatory', 10, '["Signatory"]'),
    ('KYC_ROLE_TYPE', 'INVESTMENT_ADVISER', 'Investment adviser', 11, '["Adviser"]'),

    ('SCREENING_PROVIDER', 'WORLD_CHECK', 'LSEG World-Check', 1, '["World-Check","Refinitiv World-Check","World-Check One"]'),
    ('SCREENING_PROVIDER', 'COMPLY_ADVANTAGE', 'ComplyAdvantage', 2, '["Comply Advantage"]'),
    ('SCREENING_PROVIDER', 'DOW_JONES', 'Dow Jones Risk & Compliance', 3, '["Dow Jones","Factiva","DJ R&C"]'),
    ('SCREENING_PROVIDER', 'ADMINISTRATOR', 'Fund administrator', 4, '["Administrator","Admin"]'),

    ('SCREENING_LIST_TYPE', 'SANCTIONS', 'Sanctions', 1, '["SDN","Sanctions list"]'),
    ('SCREENING_LIST_TYPE', 'PEP', 'PEP', 2, '["Politically exposed person"]'),
    ('SCREENING_LIST_TYPE', 'ADVERSE_MEDIA', 'Adverse media', 3, '["Negative news"]'),
    ('SCREENING_LIST_TYPE', 'ENFORCEMENT', 'Enforcement', 4, '["Regulatory enforcement"]'),
    ('SCREENING_LIST_TYPE', 'STATE_OWNED', 'State-owned', 5, '["SOE"]'),

    ('SCREENING_KIND', 'INITIAL', 'Initial', 1, '["Onboarding screen"]'),
    ('SCREENING_KIND', 'RESCREEN', 'Rescreen', 2, '[]'),
    ('SCREENING_KIND', 'MONITORING', 'Ongoing monitoring alert', 3, '["Ongoing monitoring","Monitoring alert"]'),

    ('SCREENING_OUTCOME', 'CLEAR', 'Clear', 1, '["No match","No hits"]'),
    ('SCREENING_OUTCOME', 'POTENTIAL_MATCH', 'Potential match', 2, '["Possible match","Hits"]'),
    ('SCREENING_OUTCOME', 'CONFIRMED_MATCH', 'Confirmed match', 3, '["True match"]'),

    ('SCREENING_DISPOSITION', 'OPEN', 'Open', 1, '["Unresolved","Pending"]'),
    ('SCREENING_DISPOSITION', 'FALSE_POSITIVE', 'False positive', 2, '["Discounted","Not a match"]'),
    ('SCREENING_DISPOSITION', 'TRUE_MATCH', 'True match', 3, '["Positive","Confirmed"]'),
    ('SCREENING_DISPOSITION', 'ESCALATED', 'Escalated', 4, '[]'),

    ('AML_ALERT_TYPE', 'THIRD_PARTY_PAYMENT', 'Third-party payment', 1, '[]'),
    ('AML_ALERT_TYPE', 'DIFFERENT_NAME', 'Payment to a different name', 2, '[]'),
    ('AML_ALERT_TYPE', 'HIGH_RISK_JURISDICTION', 'High-risk jurisdiction', 3, '[]'),
    ('AML_ALERT_TYPE', 'BANK_DETAILS_CHANGE', 'Change of bank details', 4, '[]'),
    ('AML_ALERT_TYPE', 'TRANSFER_OF_INTEREST', 'Transfer of interest', 5, '[]'),
    ('AML_ALERT_TYPE', 'UNUSUAL_REDEMPTION', 'Early or unusual redemption', 6, '[]'),
    ('AML_ALERT_TYPE', 'STRUCTURING', 'Structuring', 7, '[]'),
    ('AML_ALERT_TYPE', 'OTHER', 'Other', 8, '[]'),

    ('AML_ALERT_STATUS', 'OPEN', 'Open', 1, '[]'),
    ('AML_ALERT_STATUS', 'CLEARED', 'Cleared', 2, '["Closed"]'),
    ('AML_ALERT_STATUS', 'ESCALATED', 'Escalated', 3, '[]'),
    ('AML_ALERT_STATUS', 'REPORTED', 'Reported', 4, '["SAR filed"]')
) AS v(list_code, code, label, ord, syn) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 3. Fields
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, v.multi, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.tv, CASE WHEN v.tv THEN 'VALID_TIME' ELSE 'NONE' END, 'NONE'
FROM (VALUES
    -- The investor
    ('INVESTOR_RISK_RATING', 'AML Risk Rating', 'REFERENCE_LIST', 'Low, Medium, High or Prohibited. Written by the decision of a KYC case, from the score kyc.assess_risk gives and any override the approvers set.', 'INVESTOR', 'INVESTOR_RISK_RATING', FALSE, 'KYC', 10, TRUE),
    ('INVESTOR_KYC_APPROVED_ON', 'KYC Approved On', 'DATE', 'The date the investor''s last KYC case was approved.', 'INVESTOR', NULL, FALSE, 'KYC', 11, FALSE),
    ('INVESTOR_KYC_NEXT_REVIEW', 'Next KYC Review', 'DATE', 'The approval date plus the refresh period the client''s AML policy sets for the investor''s rating.', 'INVESTOR', NULL, FALSE, 'KYC', 12, FALSE),
    ('INVESTOR_LEGAL_FORM', 'Legal Form', 'REFERENCE_LIST', 'What kind of person or body the investor is in law.', 'INVESTOR', 'INVESTOR_LEGAL_FORM', FALSE, 'KYC', 13, FALSE),
    ('INVESTOR_REGISTRATION_NO', 'Registration Number', 'STRING', 'Company, charity or trust registration number.', 'INVESTOR', NULL, FALSE, 'KYC', 14, FALSE),
    ('INVESTOR_LEI', 'LEI', 'STRING', 'Legal Entity Identifier.', 'INVESTOR', NULL, FALSE, 'KYC', 15, FALSE),
    ('INVESTOR_FATCA_CLASS', 'FATCA Classification', 'REFERENCE_LIST', 'The investor''s classification under FATCA, from its W-9 or W-8.', 'INVESTOR', 'FATCA_CLASS', FALSE, 'Tax', 20, FALSE),
    ('INVESTOR_CRS_CLASS', 'CRS Classification', 'REFERENCE_LIST', 'The investor''s classification under the Common Reporting Standard, from its self-certification.', 'INVESTOR', 'CRS_CLASS', FALSE, 'Tax', 21, FALSE),
    ('INVESTOR_GIIN', 'GIIN', 'STRING', 'Global Intermediary Identification Number of a financial institution under FATCA.', 'INVESTOR', NULL, FALSE, 'Tax', 22, FALSE),
    ('INVESTOR_ELIGIBILITY', 'Investor Eligibility', 'REFERENCE_LIST', 'The investor tests the investor meets: accredited investor, qualified purchaser, qualified client, professional investor.', 'INVESTOR', 'INVESTOR_ELIGIBILITY', TRUE, 'Tax', 23, FALSE),
    ('INVESTOR_SOURCE_OF_WEALTH', 'Source of Wealth', 'STRING', 'How the investor, or its beneficial owners, came by its wealth. Required for enhanced due diligence.', 'INVESTOR', NULL, FALSE, 'KYC', 16, FALSE),
    ('INVESTOR_ONGOING_MONITORING', 'Ongoing Monitoring', 'BOOLEAN', 'The investor''s name is enrolled with the screening provider for ongoing monitoring.', 'INVESTOR', NULL, FALSE, 'KYC', 17, TRUE),

    -- The fund
    ('FUND_KYC_PERFORMED_BY', 'KYC Performed By', 'REFERENCE_LIST', 'Manager, or Administrator when the fund''s administrator runs KYC on its investors and reports the result. Then the investor''s standing in this fund is the administrator''s.', 'FUND', 'KYC_PERFORMED_BY', FALSE, 'KYC', 1, FALSE),
    ('FUND_SCREENING_PROVIDER', 'Screening Provider', 'REFERENCE_LIST', 'The provider the manager screens this fund''s investors with, when it differs from the client''s default.', 'FUND', 'SCREENING_PROVIDER', FALSE, 'KYC', 2, FALSE),

    -- A case
    ('KYCCASE_TYPE', 'Case Type', 'REFERENCE_LIST', 'Onboarding, periodic refresh, trigger event, new subscription or administrator report.', 'KYC_CASE', 'KYC_CASE_TYPE', FALSE, 'Case', 1, FALSE),
    ('KYCCASE_TRIGGER', 'Trigger', 'REFERENCE_LIST', 'The event that opened a trigger-event case.', 'KYC_CASE', 'KYC_CASE_TRIGGER', FALSE, 'Case', 2, FALSE),
    ('KYCCASE_STATUS', 'Case Status', 'REFERENCE_LIST', 'Where the case stands.', 'KYC_CASE', 'KYC_CASE_STATUS', FALSE, 'Case', 3, TRUE),
    ('KYCCASE_DUE_LEVEL', 'Due Diligence Level', 'REFERENCE_LIST', 'Simplified, standard or enhanced.', 'KYC_CASE', 'KYC_DUE_LEVEL', FALSE, 'Case', 4, FALSE),
    ('KYCCASE_OPENED_ON', 'Opened On', 'DATE', 'The day the case was opened.', 'KYC_CASE', NULL, FALSE, 'Case', 5, FALSE),
    ('KYCCASE_DUE_ON', 'Due On', 'DATE', 'Opened plus the days the policy gives the case type.', 'KYC_CASE', NULL, FALSE, 'Case', 6, FALSE),
    ('KYCCASE_RISK_SCORE', 'Risk Score', 'DECIMAL', 'The score kyc.assess_risk gave when the case went for approval, kept so the decision keeps the score it was made on.', 'KYC_CASE', NULL, FALSE, 'Risk', 10, FALSE),
    ('KYCCASE_RISK_PROPOSED', 'Proposed Rating', 'REFERENCE_LIST', 'The rating the score gives.', 'KYC_CASE', 'INVESTOR_RISK_RATING', FALSE, 'Risk', 11, FALSE),
    ('KYCCASE_RISK_APPROVED', 'Approved Rating', 'REFERENCE_LIST', 'The rating the approvers set. It differs from the proposed rating only with an override reason.', 'KYC_CASE', 'INVESTOR_RISK_RATING', FALSE, 'Risk', 12, FALSE),
    ('KYCCASE_OVERRIDE_REASON', 'Override Reason', 'STRING', 'Why the approved rating differs from the proposed one.', 'KYC_CASE', NULL, FALSE, 'Risk', 13, FALSE),
    ('KYCCASE_SOURCE_OF_FUNDS', 'Source of Funds', 'STRING', 'Where the money for this subscription comes from.', 'KYC_CASE', NULL, FALSE, 'Risk', 14, FALSE),
    ('KYCCASE_DECISION_NOTE', 'Decision Rationale', 'STRING', 'Why the case was decided as it was. Required on any decision.', 'KYC_CASE', NULL, FALSE, 'Decision', 20, FALSE),
    ('KYCCASE_CONDITIONS', 'Conditions', 'STRING', 'For Approved with conditions: what must follow, and by when.', 'KYC_CASE', NULL, FALSE, 'Decision', 21, FALSE),
    ('KYCCASE_DECIDED_ON', 'Decided On', 'DATE', 'The day the case was decided.', 'KYC_CASE', NULL, FALSE, 'Decision', 22, FALSE),
    ('KYCCASE_DECIDED_BY', 'Decided By', 'STRING', 'The approvers, in order, from the workflow review.', 'KYC_CASE', NULL, FALSE, 'Decision', 23, FALSE),
    ('KYCCASE_RUN_ID', 'Workflow Run', 'STRING', 'The workflow run that carries the case.', 'KYC_CASE', NULL, FALSE, 'Decision', 24, FALSE),

    -- A requirement
    ('KYCREQ_TYPE', 'Requirement', 'REFERENCE_LIST', 'What the requirement asks for.', 'KYC_REQUIREMENT', 'KYC_REQUIREMENT_TYPE', FALSE, 'Requirement', 1, FALSE),
    ('KYCREQ_STATUS', 'Status', 'REFERENCE_LIST', 'Outstanding, received, verified, waived, expired or rejected.', 'KYC_REQUIREMENT', 'KYC_REQUIREMENT_STATUS', FALSE, 'Requirement', 2, TRUE),
    ('KYCREQ_REQUESTED_ON', 'Requested On', 'DATE', 'The day it was asked for.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 3, FALSE),
    ('KYCREQ_RECEIVED_ON', 'Received On', 'DATE', 'The day the evidence arrived.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 4, FALSE),
    ('KYCREQ_VERIFIED_ON', 'Verified On', 'DATE', 'The day the evidence was checked.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 5, FALSE),
    ('KYCREQ_VERIFIED_BY', 'Verified By', 'STRING', 'Who checked the evidence.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 6, FALSE),
    ('KYCREQ_EXPIRES_ON', 'Evidence Expires On', 'DATE', 'The ID''s expiry, or the received date plus the validity months of the rule that asked for it.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 7, FALSE),
    ('KYCREQ_WAIVER_REASON', 'Waiver Reason', 'STRING', 'Why the requirement was waived. Required for Waived.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 8, FALSE),
    ('KYCREQ_RULE', 'Required By', 'STRING', 'The requirement rule that added it, so "why is this asked for?" has an answer.', 'KYC_REQUIREMENT', NULL, FALSE, 'Requirement', 9, FALSE),

    -- A party
    ('KYCPARTY_KIND', 'Party Kind', 'REFERENCE_LIST', 'A natural person or a legal entity.', 'KYC_PARTY', 'KYC_PARTY_KIND', FALSE, 'Identity', 1, FALSE),
    ('KYCPARTY_LEGAL_NAME', 'Full Legal Name', 'STRING', 'The party''s full legal name, as on its ID or registration.', 'KYC_PARTY', NULL, FALSE, 'Identity', 2, FALSE),
    ('KYCPARTY_OTHER_NAMES', 'Other Names', 'STRING', 'Former names, aliases and transliterations.', 'KYC_PARTY', NULL, TRUE, 'Identity', 3, FALSE),
    ('KYCPARTY_BIRTH_DATE', 'Date of Birth', 'DATE', 'A natural person''s date of birth. Restricted: shown only to holders of kyc.pii.read.', 'KYC_PARTY', NULL, FALSE, 'Identity', 4, FALSE),
    ('KYCPARTY_NATIONALITY', 'Nationality', 'REFERENCE_LIST', 'Every nationality the party holds.', 'KYC_PARTY', 'COUNTRY', TRUE, 'Identity', 5, FALSE),
    ('KYCPARTY_RESIDENCE', 'Country of Residence', 'REFERENCE_LIST', 'Where a natural person lives.', 'KYC_PARTY', 'COUNTRY', FALSE, 'Identity', 6, TRUE),
    ('KYCPARTY_INCORPORATED_IN', 'Country of Incorporation', 'REFERENCE_LIST', 'Where a legal entity is incorporated.', 'KYC_PARTY', 'COUNTRY', FALSE, 'Identity', 7, FALSE),
    ('KYCPARTY_ADDRESS', 'Address', 'STRING', 'Residential or registered address. Restricted: shown only to holders of kyc.pii.read.', 'KYC_PARTY', NULL, FALSE, 'Identity', 8, TRUE),
    ('KYCPARTY_ID_TYPE', 'ID Type', 'REFERENCE_LIST', 'The document that identifies the party.', 'KYC_PARTY', 'KYC_ID_TYPE', FALSE, 'Identity', 9, FALSE),
    ('KYCPARTY_ID_NUMBER', 'ID Number', 'STRING', 'The ID document''s number. Restricted: shown only to holders of kyc.pii.read.', 'KYC_PARTY', NULL, FALSE, 'Identity', 10, FALSE),
    ('KYCPARTY_ID_EXPIRES_ON', 'ID Expires On', 'DATE', 'When the ID document expires.', 'KYC_PARTY', NULL, FALSE, 'Identity', 11, FALSE),
    ('KYCPARTY_TAX_ID', 'Tax ID', 'STRING', 'Tax identification number. Restricted: shown only to holders of kyc.pii.read.', 'KYC_PARTY', NULL, FALSE, 'Identity', 12, FALSE),
    ('KYCPARTY_PEP_CLASS', 'PEP Class', 'REFERENCE_LIST', 'Whether the party is a politically exposed person, and which kind.', 'KYC_PARTY', 'PEP_CLASS', FALSE, 'Risk', 20, TRUE),
    ('KYCPARTY_PEP_POSITION', 'PEP Position', 'STRING', 'The public function that makes the party a PEP.', 'KYC_PARTY', NULL, FALSE, 'Risk', 21, FALSE),
    ('KYCPARTY_BEARER_SHARES', 'Bearer Shares or Nominees', 'BOOLEAN', 'The entity issues bearer shares or uses nominee shareholders or directors. A risk factor.', 'KYC_PARTY', NULL, FALSE, 'Risk', 22, FALSE),
    ('KYCPARTY_VERIFIED', 'Identity Verified', 'REFERENCE_LIST', 'How the party''s identity was verified.', 'KYC_PARTY', 'KYC_VERIFICATION', FALSE, 'Risk', 23, TRUE),

    -- A role
    ('KYCROLE_TYPE', 'Role', 'REFERENCE_LIST', 'The party''s role in the investor.', 'KYC_PARTY_ROLE', 'KYC_ROLE_TYPE', FALSE, 'Role', 1, FALSE),
    ('KYCROLE_OWNERSHIP_PCT', 'Direct Ownership', 'PERCENTAGE', 'Share of the record directly above the party: the investor, or the party the role is held through. A percent: 25 means 25 percent.', 'KYC_PARTY_ROLE', NULL, FALSE, 'Role', 2, TRUE),
    ('KYCROLE_CONTROL_BASIS', 'Control Basis', 'STRING', 'For a controller: voting rights, board appointment, contract.', 'KYC_PARTY_ROLE', NULL, FALSE, 'Role', 3, FALSE),
    ('KYCROLE_START', 'Since', 'DATE', 'When the party took the role.', 'KYC_PARTY_ROLE', NULL, FALSE, 'Role', 4, FALSE),
    ('KYCROLE_END', 'Until', 'DATE', 'When the role ended. An ended role leaves the ownership tree at its end date and keeps its history.', 'KYC_PARTY_ROLE', NULL, FALSE, 'Role', 5, FALSE),

    -- A screening
    ('SCREEN_PROVIDER', 'Provider', 'REFERENCE_LIST', 'Who screened the name.', 'SCREENING_RESULT', 'SCREENING_PROVIDER', FALSE, 'Screening', 1, FALSE),
    ('SCREEN_PROVIDER_REF', 'Provider Case Reference', 'STRING', 'The provider''s own reference for the screening.', 'SCREENING_RESULT', NULL, FALSE, 'Screening', 2, FALSE),
    ('SCREEN_LISTS', 'Lists Screened', 'REFERENCE_LIST', 'The kinds of list the name was screened against.', 'SCREENING_RESULT', 'SCREENING_LIST_TYPE', TRUE, 'Screening', 3, FALSE),
    ('SCREEN_RUN_AT', 'Screened At', 'TIMESTAMP', 'When the provider ran the screening.', 'SCREENING_RESULT', NULL, FALSE, 'Screening', 4, FALSE),
    ('SCREEN_KIND', 'Screening Kind', 'REFERENCE_LIST', 'Initial, rescreen, or an ongoing monitoring alert.', 'SCREENING_RESULT', 'SCREENING_KIND', FALSE, 'Screening', 5, FALSE),
    ('SCREEN_NAME_USED', 'Name Screened', 'STRING', 'The name that was sent, so a later change of name is visible.', 'SCREENING_RESULT', NULL, FALSE, 'Screening', 6, FALSE),
    ('SCREEN_HIT_COUNT', 'Potential Matches', 'INTEGER', 'How many potential matches the provider returned.', 'SCREENING_RESULT', NULL, FALSE, 'Screening', 7, FALSE),
    ('SCREEN_OUTCOME', 'Outcome', 'REFERENCE_LIST', 'Clear, potential match or confirmed match, from its hits'' dispositions.', 'SCREENING_RESULT', 'SCREENING_OUTCOME', FALSE, 'Screening', 8, TRUE),
    ('SCREEN_SUBJECT_IS_PARTY', 'Subject Is a Party', 'BOOLEAN', 'True when the name screened is a party of an investor rather than the investor itself.', 'SCREENING_RESULT', NULL, FALSE, 'Screening', 9, FALSE),

    -- A hit
    ('SCRHIT_MATCHED_NAME', 'Matched Name', 'STRING', 'The name on the list record.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 1, FALSE),
    ('SCRHIT_LIST_TYPE', 'List Type', 'REFERENCE_LIST', 'Sanctions, PEP, adverse media, enforcement or state-owned.', 'SCREENING_HIT', 'SCREENING_LIST_TYPE', FALSE, 'Hit', 2, FALSE),
    ('SCRHIT_LIST_SOURCE', 'List', 'STRING', 'The list itself: OFAC SDN, EU consolidated, UK HMT, UN, a newspaper.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 3, FALSE),
    ('SCRHIT_SCORE', 'Match Score', 'PERCENTAGE', 'The provider''s match score, a percent.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 4, FALSE),
    ('SCRHIT_MATCHED_ON', 'Matched On', 'STRING', 'What the provider matched on: name, date of birth, nationality, address.', 'SCREENING_HIT', NULL, TRUE, 'Hit', 5, FALSE),
    ('SCRHIT_DETAILS', 'Hit Details', 'STRING', 'The provider''s profile of the list record: born, nationality, residence, other names, programme, link.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 6, FALSE),
    ('SCRHIT_DISPOSITION', 'Disposition', 'REFERENCE_LIST', 'Open, false positive, true match or escalated.', 'SCREENING_HIT', 'SCREENING_DISPOSITION', FALSE, 'Hit', 7, TRUE),
    ('SCRHIT_REASON', 'Disposition Reason', 'STRING', 'Why the hit was decided as it was. Required for any disposition.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 8, FALSE),
    ('SCRHIT_DECIDED_BY', 'Decided By', 'STRING', 'The approvers, from the workflow review.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 9, FALSE),
    ('SCRHIT_DECIDED_ON', 'Decided On', 'DATE', 'The day the hit was decided.', 'SCREENING_HIT', NULL, FALSE, 'Hit', 10, FALSE),

    -- An alert
    ('AMLALERT_TYPE', 'Alert Type', 'REFERENCE_LIST', 'What the alert flags.', 'AML_ALERT', 'AML_ALERT_TYPE', FALSE, 'Alert', 1, FALSE),
    ('AMLALERT_RAISED_ON', 'Raised On', 'DATE', 'The day the alert was raised.', 'AML_ALERT', NULL, FALSE, 'Alert', 2, FALSE),
    ('AMLALERT_AMOUNT', 'Amount', 'CURRENCY', 'The amount of the movement flagged.', 'AML_ALERT', NULL, FALSE, 'Alert', 3, FALSE),
    ('AMLALERT_DETAIL', 'What Was Seen', 'STRING', 'Written by the rule that raised it.', 'AML_ALERT', NULL, FALSE, 'Alert', 4, FALSE),
    ('AMLALERT_STATUS', 'Status', 'REFERENCE_LIST', 'Open, cleared, escalated or reported.', 'AML_ALERT', 'AML_ALERT_STATUS', FALSE, 'Alert', 5, TRUE),
    ('AMLALERT_REASON', 'Reason', 'STRING', 'Why the alert was cleared or escalated.', 'AML_ALERT', NULL, FALSE, 'Alert', 6, FALSE),
    ('AMLALERT_SAR_FILED_ON', 'SAR Filed On', 'DATE', 'The day a suspicious activity report was filed. Restricted to kyc.sar.', 'AML_ALERT', NULL, FALSE, 'Reporting', 10, FALSE),
    ('AMLALERT_SAR_REF', 'SAR Reference', 'STRING', 'The regulator''s reference for the report. Restricted to kyc.sar.', 'AML_ALERT', NULL, FALSE, 'Reporting', 11, FALSE)
) AS v(code, name, dtype, descr, dom, list, multi, section, grp, tv)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    reference_list_code = EXCLUDED.reference_list_code,
    data_type = EXCLUDED.data_type,
    is_multi_valued = EXCLUDED.is_multi_valued,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_time_varying = EXCLUDED.is_time_varying,
    time_dimension = EXCLUDED.time_dimension
-- A field of the same code on another record type is someone else's: never move it.
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- Who may read them. Everything on a KYC record needs kyc.read; a party's
-- identity details kyc.pii.read; a SAR kyc.sar. On the investor only the
-- source of wealth is held back: standing and rating are on the ribbon.
UPDATE metadata_register.attribute_register
SET restricted_permission = CASE
        WHEN attribute_code IN ('KYCPARTY_BIRTH_DATE', 'KYCPARTY_ADDRESS', 'KYCPARTY_ID_NUMBER', 'KYCPARTY_TAX_ID') THEN 'kyc.pii.read'
        WHEN attribute_code IN ('AMLALERT_SAR_FILED_ON', 'AMLALERT_SAR_REF') THEN 'kyc.sar'
        ELSE 'kyc.read'
    END,
    updated_at = NOW()
WHERE domain_code IN ('KYC_CASE', 'KYC_REQUIREMENT', 'KYC_PARTY', 'KYC_PARTY_ROLE', 'SCREENING_RESULT', 'SCREENING_HIT', 'AML_ALERT')
   OR attribute_code = 'INVESTOR_SOURCE_OF_WEALTH';

-- ============================================================
-- 4. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('KYC_CASE_STANDARD', 'Standard KYC Case', 'KYC_CASE', 'One due diligence review of one investor'),
    ('KYC_REQUIREMENT_STANDARD', 'Standard KYC Requirement', 'KYC_REQUIREMENT', 'One item a KYC case must meet'),
    ('KYC_PARTY_STANDARD', 'Standard KYC Party', 'KYC_PARTY', 'A person or entity behind an investor'),
    ('KYC_PARTY_ROLE_STANDARD', 'Standard KYC Party Role', 'KYC_PARTY_ROLE', 'One party''s role in one investor'),
    ('SCREENING_RESULT_STANDARD', 'Standard Screening Result', 'SCREENING_RESULT', 'One screening of one name'),
    ('SCREENING_HIT_STANDARD', 'Standard Screening Hit', 'SCREENING_HIT', 'One potential match'),
    ('AML_ALERT_STANDARD', 'Standard AML Alert', 'AML_ALERT', 'One AML flag')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code = a.domain_code || '_STANDARD'
WHERE a.domain_code IN ('KYC_CASE', 'KYC_REQUIREMENT', 'KYC_PARTY', 'KYC_PARTY_ROLE', 'SCREENING_RESULT', 'SCREENING_HIT', 'AML_ALERT')
   OR a.attribute_code IN ('INVESTOR_RISK_RATING', 'INVESTOR_KYC_APPROVED_ON', 'INVESTOR_KYC_NEXT_REVIEW', 'INVESTOR_LEGAL_FORM',
                           'INVESTOR_REGISTRATION_NO', 'INVESTOR_LEI', 'INVESTOR_FATCA_CLASS', 'INVESTOR_CRS_CLASS', 'INVESTOR_GIIN',
                           'INVESTOR_ELIGIBILITY', 'INVESTOR_SOURCE_OF_WEALTH', 'INVESTOR_ONGOING_MONITORING',
                           'FUND_KYC_PERFORMED_BY', 'FUND_SCREENING_PROVIDER')
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 5. Links. Each points from the record that has one to the record it is
-- about, as POSITION_FUND does: parent_entity_id is the case, the role, the
-- result; child_entity_id the investor, the party, the fund.
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required, coverage_from_side, required_unless_attribute_code
) VALUES
    ('KYCCASE_INVESTOR', 'Case of investor', 'KYC_CASE', 'INVESTOR', 'The investor the case reviews', 'MANY_TO_ONE', TRUE, 'CHILD', NULL),
    ('KYCCASE_COMMITMENT', 'Case for commitment', 'KYC_CASE', 'INVESTOR_COMMITMENT', 'The commitment that opened a new-subscription case', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('KYCCASE_FUND', 'Case in fund', 'KYC_CASE', 'FUND', 'The fund whose administrator runs this case. Blank for the manager''s own case, which covers every fund the manager runs KYC for', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('ACTIVITY_COMMITMENT', 'Activity allocated to commitment', 'CAPITAL_ACTIVITY', 'INVESTOR_COMMITMENT', 'A call or distribution allocated to one investor''s commitment', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('BANK_TXN_INVESTOR', 'Bank movement of investor', 'BANK_TRANSACTION', 'INVESTOR', 'The investor a bank movement was paid by or to', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('KYCREQ_CASE', 'Requirement of case', 'KYC_REQUIREMENT', 'KYC_CASE', 'The case the requirement belongs to', 'MANY_TO_ONE', TRUE, 'CHILD', NULL),
    ('KYCREQ_PARTY', 'Requirement about party', 'KYC_REQUIREMENT', 'KYC_PARTY', 'The party a requirement is about, when it is about one', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('KYCROLE_INVESTOR', 'Role in investor', 'KYC_PARTY_ROLE', 'INVESTOR', 'The investor whose ownership or control the role describes', 'MANY_TO_ONE', TRUE, 'CHILD', NULL),
    ('KYCROLE_PARTY', 'Role held by party', 'KYC_PARTY_ROLE', 'KYC_PARTY', 'The party that holds the role', 'MANY_TO_ONE', TRUE, 'CHILD', NULL),
    ('KYCROLE_THROUGH', 'Role held through party', 'KYC_PARTY_ROLE', 'KYC_PARTY', 'The intermediate party the role is held through; blank when held directly in the investor', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('SCREEN_SUBJECT_INVESTOR', 'Screening of investor', 'SCREENING_RESULT', 'INVESTOR', 'The investor whose name was screened', 'MANY_TO_ONE', TRUE, 'CHILD', 'SCREEN_SUBJECT_IS_PARTY'),
    ('SCREEN_SUBJECT_PARTY', 'Screening of party', 'SCREENING_RESULT', 'KYC_PARTY', 'The party whose name was screened', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('SCREEN_CASE', 'Screening for case', 'SCREENING_RESULT', 'KYC_CASE', 'The case the screening was run for', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('SCRHIT_RESULT', 'Hit of screening', 'SCREENING_HIT', 'SCREENING_RESULT', 'The screening that returned the hit', 'MANY_TO_ONE', TRUE, 'CHILD', NULL),
    ('AMLALERT_INVESTOR', 'Alert on investor', 'AML_ALERT', 'INVESTOR', 'The investor the alert is about', 'MANY_TO_ONE', TRUE, 'CHILD', NULL),
    ('AMLALERT_ACTIVITY', 'Alert on activity', 'AML_ALERT', 'CAPITAL_ACTIVITY', 'The call or distribution flagged', 'MANY_TO_ONE', FALSE, 'CHILD', NULL),
    ('AMLALERT_BANK_TXN', 'Alert on bank movement', 'AML_ALERT', 'BANK_TRANSACTION', 'The bank movement flagged', 'MANY_TO_ONE', FALSE, 'CHILD', NULL)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required,
    coverage_from_side = EXCLUDED.coverage_from_side,
    required_unless_attribute_code = EXCLUDED.required_unless_attribute_code;

-- ============================================================
-- 6. Evidence as documents
-- ============================================================

INSERT INTO docs.document_types (client_id, type_code, type_name, description)
SELECT NULL, v.code, v.name, v.descr
FROM (VALUES
    ('KYC_IDENTITY', 'KYC identity document', 'A passport, national ID or driving licence, certified or not, for a party of an investor.'),
    ('KYC_ADDRESS', 'KYC proof of address', 'A utility bill, bank statement or similar showing where a party lives.'),
    ('KYC_CORPORATE', 'KYC corporate document', 'Certificate of incorporation, registers of members and directors, trust deed, ownership chart, signatory list.'),
    ('KYC_TAX_FORM', 'Tax form', 'A W-9, W-8BEN, W-8BEN-E or CRS self-certification.'),
    ('KYC_WEALTH', 'Source of wealth or funds', 'Evidence of where an investor''s wealth or a subscription''s money comes from.'),
    ('KYC_ELIGIBILITY', 'Eligibility evidence', 'An accreditation letter or evidence of qualified purchaser status.'),
    ('KYC_SCREENING_REPORT', 'Screening report', 'A screening provider''s report on a name.'),
    ('KYC_ADMIN_REPORT', 'Administrator KYC report', 'A fund administrator''s report of the KYC it ran on a fund''s investors.')
) AS v(code, name, descr)
WHERE NOT EXISTS (SELECT 1 FROM docs.document_types d WHERE d.client_id IS NULL AND d.type_code = v.code);

-- ============================================================
-- 7. Policy held as data (section 3.6)
-- ============================================================

CREATE SCHEMA IF NOT EXISTS kyc;
GRANT USAGE ON SCHEMA kyc TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS kyc.policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL UNIQUE REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    default_screening_provider TEXT,
    ubo_threshold_pct NUMERIC NOT NULL DEFAULT 25,
    high_risk_ubo_threshold_pct NUMERIC NOT NULL DEFAULT 10,
    -- {"LOW": 36, "MEDIUM": 24, "HIGH": 12}
    refresh_months JSONB NOT NULL DEFAULT '{"LOW": 36, "MEDIUM": 24, "HIGH": 12}',
    -- Days before the next review that a refresh opens and the date turns amber.
    review_notice_days INTEGER NOT NULL DEFAULT 60,
    -- {"LOW": 1, "MEDIUM": 1, "HIGH": 2}
    approvals_by_rating JSONB NOT NULL DEFAULT '{"LOW": 1, "MEDIUM": 1, "HIGH": 2}',
    -- {"PEP": 1, "ADVERSE_MEDIA": 1, "SANCTIONS": 2}, whatever the disposition
    approvals_by_hit_list JSONB NOT NULL DEFAULT '{"PEP": 1, "ADVERSE_MEDIA": 1, "ENFORCEMENT": 1, "STATE_OWNED": 1, "SANCTIONS": 2}',
    -- Days to finish a case, by case type.
    case_days JSONB NOT NULL DEFAULT '{"ONBOARDING": 30, "PERIODIC_REFRESH": 30, "TRIGGER_EVENT": 14, "NEW_SUBSCRIPTION": 30, "ADMINISTRATOR_REPORT": 14}',
    -- Score bands, lowest first: [{"rating": "LOW", "from": 0}, {"rating": "MEDIUM", "from": 4}, {"rating": "HIGH", "from": 8}]
    rating_bands JSONB NOT NULL DEFAULT '[{"rating": "LOW", "from": 0}, {"rating": "MEDIUM", "from": 4}, {"rating": "HIGH", "from": 8}]',
    -- The due diligence level a rating calls for.
    due_level_by_rating JSONB NOT NULL DEFAULT '{"LOW": "STANDARD", "MEDIUM": "STANDARD", "HIGH": "ENHANCED", "PROHIBITED": "ENHANCED"}',
    retention_years INTEGER NOT NULL DEFAULT 5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE kyc.policies IS 'A client''s AML policy: ownership thresholds, refresh periods, approvals, case days, rating bands. One row per client. docs/INVESTOR_KYC_AML.md 3.6.';

CREATE TABLE IF NOT EXISTS kyc.requirement_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    rule_code TEXT NOT NULL,
    requirement_type_code TEXT NOT NULL,
    -- INVESTOR: one requirement on the investor. PARTY: one for each party holding one of party_roles
    -- (or each beneficial owner when party_roles is empty), of party_kind when set.
    applies_to TEXT NOT NULL CHECK (applies_to IN ('INVESTOR', 'PARTY')),
    party_roles TEXT[] NOT NULL DEFAULT '{}',
    party_kind TEXT,
    population_filter_id UUID REFERENCES public.population_filters(id) ON DELETE SET NULL,
    from_due_level TEXT NOT NULL DEFAULT 'STANDARD' CHECK (from_due_level IN ('SIMPLIFIED', 'STANDARD', 'ENHANCED')),
    validity_months INTEGER,
    blocks_approval BOOLEAN NOT NULL DEFAULT TRUE,
    description TEXT,
    display_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (client_id, rule_code)
);
COMMENT ON TABLE kyc.requirement_rules IS 'One requirement that applies to a population of investors or their parties, from a due diligence level. docs/INVESTOR_KYC_AML.md 3.6.';

CREATE TABLE IF NOT EXISTS kyc.risk_factors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    factor_code TEXT NOT NULL,
    label TEXT NOT NULL,
    -- An investor attribute code, or a measure kyc.risk_measure works out:
    -- COUNTRY_RISK, PEP_AMONG_PARTIES, OWNERSHIP_LAYERS, BEARER_SHARES, CONFIRMED_ADVERSE_MEDIA, CONFIRMED_SANCTIONS.
    reads TEXT NOT NULL,
    -- [{"value": "TRUST", "points": 3}, {"from": 3, "points": 3}, {"points": 0}]: the first band that fits gives the points;
    -- a band with neither value nor from is the default.
    bands JSONB NOT NULL DEFAULT '[]',
    -- A value that makes the rating Prohibited, whatever the score.
    prohibits TEXT[] NOT NULL DEFAULT '{}',
    display_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (client_id, factor_code)
);
COMMENT ON TABLE kyc.risk_factors IS 'One factor in an investor''s AML risk score: what it reads and the points each value gives. docs/INVESTOR_KYC_AML.md 3.6.';

CREATE TABLE IF NOT EXISTS kyc.country_risk (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    country_code TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('LOW', 'MEDIUM', 'HIGH', 'PROHIBITED')),
    basis TEXT,
    valid_from DATE NOT NULL DEFAULT DATE '1900-01-01',
    valid_to DATE NOT NULL DEFAULT DATE '9999-12-31',
    UNIQUE (client_id, country_code, valid_from)
);
COMMENT ON TABLE kyc.country_risk IS 'One country''s AML risk for a client from a date (FATF lists, Basel AML Index, internal). A country with no row is Low. docs/INVESTOR_KYC_AML.md 3.6.';

DO $$
DECLARE
    v_table TEXT;
BEGIN
    FOREACH v_table IN ARRAY ARRAY['policies', 'requirement_rules', 'risk_factors', 'country_risk'] LOOP
        EXECUTE format('ALTER TABLE kyc.%I ENABLE ROW LEVEL SECURITY', v_table);
        EXECUTE format('DROP POLICY IF EXISTS %I ON kyc.%I', v_table || '_read', v_table);
        EXECUTE format('DROP POLICY IF EXISTS %I ON kyc.%I', v_table || '_write', v_table);
        EXECUTE format('CREATE POLICY %I ON kyc.%I FOR SELECT TO authenticated USING (tenancy.schema_row_visible(client_id))', v_table || '_read', v_table);
        EXECUTE format('CREATE POLICY %I ON kyc.%I FOR ALL TO authenticated USING (tenancy.can_write_schema_row(client_id)) WITH CHECK (tenancy.can_write_schema_row(client_id))', v_table || '_write', v_table);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON kyc.%I TO authenticated, service_role', v_table);
    END LOOP;
END $$;

-- ============================================================
-- 8. Reading values and links for the interpreters
-- ============================================================

-- One record's winning text value of an attribute on a date, through the shared reader.
-- Multi-valued attributes give their values comma-joined.
CREATE OR REPLACE FUNCTION kyc.value_of(p_entity_id UUID, p_attribute_code TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql STABLE
SET search_path = kyc, golden_master, metadata_register, pg_temp
AS $$
    SELECT string_agg(COALESCE(w.golden_value, w.golden_value_numeric::text, w.golden_value_date::text), ',' ORDER BY w.golden_value)
    FROM golden_master.winning_attribute_values(
        ARRAY[p_entity_id],
        ARRAY(SELECT id FROM metadata_register.attribute_register WHERE attribute_code = p_attribute_code),
        p_as_of, p_knowledge, FALSE) AS w;
$$;

-- The records linked to a set by one link type, a hop at a time: UP from the
-- record a link points at (the investor) to the records that point at it (its
-- cases); DOWN the other way.
CREATE OR REPLACE FUNCTION kyc.linked(p_ids UUID[], p_relationship_code TEXT, p_direction TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS UUID[]
LANGUAGE sql STABLE
SET search_path = kyc, compliance, pg_temp
AS $$
    SELECT COALESCE(array_agg(entity_id), '{}')
    FROM compliance.walk_relationship(p_ids, p_relationship_code, p_direction, FALSE, p_as_of, p_knowledge);
$$;

-- The client a record belongs to.
CREATE OR REPLACE FUNCTION kyc.client_of(p_entity_id UUID)
RETURNS UUID
LANGUAGE sql STABLE
SET search_path = kyc, entity_instances, pg_temp
AS $$
    SELECT entity_instances.record_client_id(p_entity_id);
$$;

-- An investor's parties: every party holding a role in it, with the role.
CREATE OR REPLACE FUNCTION kyc.investor_roles(p_investor UUID, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (role_id UUID, party_id UUID, through_id UUID, role_type TEXT, ownership_pct NUMERIC)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT r.role_id,
           (kyc.linked(ARRAY[r.role_id], 'KYCROLE_PARTY', 'DOWN', p_as_of, p_knowledge))[1],
           (kyc.linked(ARRAY[r.role_id], 'KYCROLE_THROUGH', 'DOWN', p_as_of, p_knowledge))[1],
           kyc.value_of(r.role_id, 'KYCROLE_TYPE', p_as_of, p_knowledge),
           NULLIF(kyc.value_of(r.role_id, 'KYCROLE_OWNERSHIP_PCT', p_as_of, p_knowledge), '')::numeric
    FROM unnest(kyc.linked(ARRAY[p_investor], 'KYCROLE_INVESTOR', 'UP', p_as_of, p_knowledge)) AS r(role_id)
    -- An ended role leaves the tree at its end date.
    WHERE COALESCE(NULLIF(kyc.value_of(r.role_id, 'KYCROLE_END', p_as_of, p_knowledge), '')::date, DATE '9999-12-31') >= p_as_of;
$$;

-- The hits on an investor's own screenings and its parties', with their list type and disposition.
CREATE OR REPLACE FUNCTION kyc.investor_hits(p_investor UUID, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (hit_id UUID, result_id UUID, list_type TEXT, disposition TEXT)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    WITH parties AS (
        SELECT DISTINCT party_id FROM kyc.investor_roles(p_investor, p_as_of, p_knowledge) WHERE party_id IS NOT NULL
    ), results AS (
        SELECT unnest(kyc.linked(ARRAY[p_investor], 'SCREEN_SUBJECT_INVESTOR', 'UP', p_as_of, p_knowledge)) AS result_id
        UNION
        SELECT unnest(kyc.linked(ARRAY(SELECT party_id FROM parties), 'SCREEN_SUBJECT_PARTY', 'UP', p_as_of, p_knowledge))
    )
    SELECT h.hit_id, r.result_id,
           kyc.value_of(h.hit_id, 'SCRHIT_LIST_TYPE', p_as_of, p_knowledge),
           COALESCE(kyc.value_of(h.hit_id, 'SCRHIT_DISPOSITION', p_as_of, p_knowledge), 'OPEN')
    FROM results AS r
    CROSS JOIN LATERAL unnest(kyc.linked(ARRAY[r.result_id], 'SCRHIT_RESULT', 'UP', p_as_of, p_knowledge)) AS h(hit_id);
$$;

-- ============================================================
-- 9. The risk score (section 3.6): the one interpreter
-- ============================================================

-- A measure a risk factor reads, worked out for one investor: its value and
-- what it was read from.
CREATE OR REPLACE FUNCTION kyc.risk_measure(p_investor UUID, p_reads TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS TABLE (value TEXT, numeric_value NUMERIC, read_from JSONB)
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_investor);
    v_countries TEXT[];
    v_worst TEXT;
    v_n NUMERIC;
    v_parties UUID[];
BEGIN
    SELECT COALESCE(array_agg(DISTINCT party_id), '{}') INTO v_parties FROM kyc.investor_roles(p_investor, p_as_of, p_knowledge) WHERE party_id IS NOT NULL;

    IF p_reads = 'COUNTRY_RISK' THEN
        -- The worst AML country risk among the investor's domicile and every party's residence, nationality and incorporation.
        SELECT array_agg(DISTINCT c) INTO v_countries
        FROM (
            SELECT kyc.value_of(p_investor, 'INVESTOR_DOMICILE', p_as_of, p_knowledge) AS c
            UNION ALL
            SELECT unnest(string_to_array(kyc.value_of(p, a, p_as_of, p_knowledge), ','))
            FROM unnest(v_parties) AS p, unnest(ARRAY['KYCPARTY_RESIDENCE', 'KYCPARTY_NATIONALITY', 'KYCPARTY_INCORPORATED_IN']) AS a
        ) AS x WHERE c IS NOT NULL AND c <> '';
        SELECT r.rating INTO v_worst
        FROM unnest(COALESCE(v_countries, '{}')) AS c
        JOIN kyc.country_risk AS r ON r.client_id = v_client AND r.country_code = c AND p_as_of BETWEEN r.valid_from AND r.valid_to
        ORDER BY array_position(ARRAY['LOW', 'MEDIUM', 'HIGH', 'PROHIBITED'], r.rating) DESC
        LIMIT 1;
        RETURN QUERY SELECT COALESCE(v_worst, 'LOW'), NULL::numeric,
            jsonb_build_object('countries', COALESCE(to_jsonb(v_countries), '[]'::jsonb), 'parties', cardinality(v_parties));
    ELSIF p_reads = 'PEP_AMONG_PARTIES' THEN
        SELECT count(*) INTO v_n FROM unnest(v_parties) AS p
        WHERE COALESCE(kyc.value_of(p, 'KYCPARTY_PEP_CLASS', p_as_of, p_knowledge), 'NOT_PEP') NOT IN ('NOT_PEP', '');
        RETURN QUERY SELECT CASE WHEN v_n > 0 THEN 'YES' ELSE 'NO' END, v_n, jsonb_build_object('peps', v_n, 'parties', cardinality(v_parties));
    ELSIF p_reads = 'OWNERSHIP_LAYERS' THEN
        -- The longest chain from the investor to a natural person, through roles held through other parties.
        WITH RECURSIVE roles AS (
            SELECT * FROM kyc.investor_roles(p_investor, p_as_of, p_knowledge) WHERE role_type IN ('OWNER', 'CONTROLLER', 'GENERAL_PARTNER')
        ), chain AS (
            SELECT party_id, 1 AS depth, ARRAY[party_id] AS seen FROM roles WHERE through_id IS NULL
            UNION ALL
            SELECT r.party_id, c.depth + 1, c.seen || r.party_id
            FROM chain AS c JOIN roles AS r ON r.through_id = c.party_id
            WHERE NOT r.party_id = ANY (c.seen) AND c.depth < 12
        )
        SELECT COALESCE(max(depth), 0) INTO v_n FROM chain;
        RETURN QUERY SELECT v_n::text, v_n, jsonb_build_object('layers', v_n);
    ELSIF p_reads = 'BEARER_SHARES' THEN
        SELECT count(*) INTO v_n FROM unnest(v_parties) AS p WHERE kyc.value_of(p, 'KYCPARTY_BEARER_SHARES', p_as_of, p_knowledge) IN ('true', 't', 'TRUE');
        RETURN QUERY SELECT CASE WHEN v_n > 0 THEN 'YES' ELSE 'NO' END, v_n, jsonb_build_object('parties', v_n);
    ELSIF p_reads IN ('CONFIRMED_ADVERSE_MEDIA', 'CONFIRMED_SANCTIONS') THEN
        SELECT count(*) INTO v_n FROM kyc.investor_hits(p_investor, p_as_of, p_knowledge) AS h
        WHERE h.disposition = 'TRUE_MATCH' AND h.list_type = CASE WHEN p_reads = 'CONFIRMED_SANCTIONS' THEN 'SANCTIONS' ELSE 'ADVERSE_MEDIA' END;
        RETURN QUERY SELECT CASE WHEN v_n > 0 THEN 'YES' ELSE 'NO' END, v_n, jsonb_build_object('confirmedHits', v_n);
    ELSE
        -- An attribute of the investor.
        RETURN QUERY SELECT kyc.value_of(p_investor, p_reads, p_as_of, p_knowledge), NULL::numeric, jsonb_build_object('attribute', p_reads);
    END IF;
END;
$$;

-- The points a value earns from a factor's bands: the first band that fits.
CREATE OR REPLACE FUNCTION kyc.band_points(p_bands JSONB, p_value TEXT)
RETURNS TABLE (points NUMERIC, band JSONB)
LANGUAGE sql IMMUTABLE
AS $$
    SELECT (b ->> 'points')::numeric, b
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_bands) = 'array' THEN p_bands ELSE '[]'::jsonb END) WITH ORDINALITY AS t(b, n)
    WHERE (b ? 'value' AND upper(b ->> 'value') = upper(COALESCE(p_value, '')))
       OR (b ? 'from' AND p_value ~ '^-?[0-9]+(\.[0-9]+)?$' AND p_value::numeric >= (b ->> 'from')::numeric
           AND (NOT b ? 'to' OR p_value::numeric <= (b ->> 'to')::numeric))
       OR (NOT b ? 'value' AND NOT b ? 'from')
    ORDER BY (NOT b ? 'value' AND NOT b ? 'from'), n
    LIMIT 1;
$$;

-- An investor's AML risk on a date: each factor's value, points and what it
-- read; the score; and the rating its client's bands give, or Prohibited when
-- a factor's value prohibits. The KYC tab, the register, the case's approval
-- step and the assistant all call this. Nothing else scores risk.
CREATE OR REPLACE FUNCTION kyc.assess_risk(p_investor UUID, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_investor);
    v_policy kyc.policies;
    v_factor kyc.risk_factors;
    v_measure RECORD;
    v_points RECORD;
    v_factors JSONB := '[]'::jsonb;
    v_score NUMERIC := 0;
    v_prohibited TEXT[] := '{}';
    v_rating TEXT;
BEGIN
    IF v_client IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_policy FROM kyc.policies WHERE client_id = v_client;
    FOR v_factor IN SELECT * FROM kyc.risk_factors WHERE client_id = v_client AND is_active ORDER BY display_order, factor_code LOOP
        SELECT * INTO v_measure FROM kyc.risk_measure(p_investor, v_factor.reads, p_as_of, p_knowledge);
        SELECT * INTO v_points FROM kyc.band_points(v_factor.bands, v_measure.value);
        v_score := v_score + COALESCE(v_points.points, 0);
        IF upper(COALESCE(v_measure.value, '')) = ANY (ARRAY(SELECT upper(x) FROM unnest(v_factor.prohibits) AS x)) THEN
            v_prohibited := v_prohibited || v_factor.label;
        END IF;
        v_factors := v_factors || jsonb_build_object(
            'factor', v_factor.factor_code,
            'label', v_factor.label,
            'reads', v_factor.reads,
            'value', v_measure.value,
            'points', COALESCE(v_points.points, 0),
            'band', v_points.band,
            'readFrom', v_measure.read_from,
            'prohibits', upper(COALESCE(v_measure.value, '')) = ANY (ARRAY(SELECT upper(x) FROM unnest(v_factor.prohibits) AS x))
        );
    END LOOP;
    SELECT b ->> 'rating' INTO v_rating
    FROM jsonb_array_elements(COALESCE(v_policy.rating_bands, '[{"rating": "LOW", "from": 0}, {"rating": "MEDIUM", "from": 4}, {"rating": "HIGH", "from": 8}]'::jsonb)) AS b
    WHERE v_score >= COALESCE((b ->> 'from')::numeric, 0)
    ORDER BY COALESCE((b ->> 'from')::numeric, 0) DESC
    LIMIT 1;
    IF cardinality(v_prohibited) > 0 THEN
        v_rating := 'PROHIBITED';
    END IF;
    RETURN jsonb_build_object(
        'investorId', p_investor,
        'asOf', p_as_of,
        'factors', v_factors,
        'score', v_score,
        'rating', COALESCE(v_rating, 'LOW'),
        'prohibitedBy', to_jsonb(v_prohibited),
        'bands', COALESCE(v_policy.rating_bands, '[]'::jsonb),
        'hasPolicy', v_policy.id IS NOT NULL
    );
END;
$$;

-- ============================================================
-- 10. Where an investor stands (section 3.7)
-- ============================================================

-- Worst first. Used to pick an investor's standing across its funds.
CREATE OR REPLACE FUNCTION kyc.standing_rank(p_status TEXT)
RETURNS INTEGER
LANGUAGE sql IMMUTABLE
AS $$
    SELECT COALESCE(array_position(ARRAY['ON_HOLD', 'REJECTED', 'NOT_STARTED', 'REFRESH_DUE', 'IN_REVIEW', 'CLEARED'], p_status), 3);
$$;

-- What a decided case says about the investor.
CREATE OR REPLACE FUNCTION kyc.case_standing(p_case_status TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE
        WHEN p_case_status IN ('APPROVED', 'APPROVED_WITH_CONDITIONS') THEN 'CLEARED'
        WHEN p_case_status = 'REJECTED' THEN 'REJECTED'
        WHEN p_case_status IN ('OPEN', 'AWAITING_INVESTOR', 'IN_REVIEW', 'AWAITING_APPROVAL') THEN 'IN_REVIEW'
        ELSE NULL
    END;
$$;

-- One investor's standing on a date, with why. With a fund: in that fund,
-- reading the administrator's case for it when the fund's administrator runs
-- KYC, else the manager's. With no fund: the worst across the funds it has a
-- commitment to, and the manager's own.
--
--   standing  CLEARED, IN_REVIEW, REFRESH_DUE, NOT_STARTED, REJECTED or ON_HOLD
--   stored    the status the last decision wrote (INVESTOR_KYC_STATUS) or the administrator's case's
--   because   what overrode it: a past review date, an open or confirmed sanctions hit
CREATE OR REPLACE FUNCTION kyc.investor_standing(p_investor UUID, p_fund UUID DEFAULT NULL, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql STABLE
SET search_path = kyc, pg_temp
AS $$
DECLARE
    v_stored TEXT;
    v_standing TEXT;
    v_because TEXT;
    v_next DATE;
    v_hold_hit UUID;
    v_admin_case UUID;
    v_case_status TEXT;
    v_funds UUID[];
    v_fund UUID;
    v_each JSONB;
    v_worst JSONB;
BEGIN
    IF p_investor IS NULL THEN
        RETURN NULL;
    END IF;

    -- An open sanctions hit, or a confirmed sanctions match, holds the investor everywhere.
    SELECT h.hit_id INTO v_hold_hit
    FROM kyc.investor_hits(p_investor, p_as_of, p_knowledge) AS h
    WHERE h.list_type = 'SANCTIONS' AND h.disposition IN ('OPEN', 'TRUE_MATCH', 'ESCALATED')
    ORDER BY (h.disposition = 'TRUE_MATCH') DESC
    LIMIT 1;

    IF p_fund IS NULL THEN
        -- Every fund the investor has a commitment to, read one at a time; the worst wins.
        v_funds := kyc.linked(kyc.linked(ARRAY[p_investor], 'COMMITMENT_INVESTOR', 'UP', p_as_of, p_knowledge), 'COMMITMENT_FUND', 'DOWN', p_as_of, p_knowledge);
        v_worst := NULL;
        FOREACH v_fund IN ARRAY v_funds LOOP
            IF kyc.value_of(v_fund, 'FUND_KYC_PERFORMED_BY', p_as_of, p_knowledge) = 'ADMINISTRATOR' THEN
                v_each := kyc.investor_standing(p_investor, v_fund, p_as_of, p_knowledge);
                IF v_worst IS NULL OR kyc.standing_rank(v_each ->> 'standing') < kyc.standing_rank(v_worst ->> 'standing') THEN
                    v_worst := v_each;
                END IF;
            END IF;
        END LOOP;
    END IF;

    IF p_fund IS NOT NULL AND kyc.value_of(p_fund, 'FUND_KYC_PERFORMED_BY', p_as_of, p_knowledge) = 'ADMINISTRATOR' THEN
        -- The administrator's latest case for this investor in this fund.
        SELECT c INTO v_admin_case
        FROM unnest(kyc.linked(ARRAY[p_investor], 'KYCCASE_INVESTOR', 'UP', p_as_of, p_knowledge)) AS c
        WHERE p_fund = ANY (kyc.linked(ARRAY[c], 'KYCCASE_FUND', 'DOWN', p_as_of, p_knowledge))
        ORDER BY kyc.value_of(c, 'KYCCASE_OPENED_ON', p_as_of, p_knowledge) DESC NULLS LAST
        LIMIT 1;
        v_case_status := kyc.value_of(v_admin_case, 'KYCCASE_STATUS', p_as_of, p_knowledge);
        v_stored := COALESCE(kyc.case_standing(v_case_status), 'NOT_STARTED');
        v_next := NULLIF(kyc.value_of(v_admin_case, 'KYCCASE_DUE_ON', p_as_of, p_knowledge), '')::date;
        IF v_stored = 'CLEARED' THEN
            v_next := NULL;
        END IF;
    ELSE
        v_stored := COALESCE(NULLIF(kyc.value_of(p_investor, 'INVESTOR_KYC_STATUS', p_as_of, p_knowledge), ''), 'NOT_STARTED');
        v_next := NULLIF(kyc.value_of(p_investor, 'INVESTOR_KYC_NEXT_REVIEW', p_as_of, p_knowledge), '')::date;
    END IF;

    v_standing := v_stored;
    IF v_hold_hit IS NOT NULL THEN
        v_standing := 'ON_HOLD';
        v_because := 'SANCTIONS_HIT';
    ELSIF v_stored = 'CLEARED' AND v_next IS NOT NULL AND v_next < p_as_of THEN
        v_standing := 'REFRESH_DUE';
        v_because := 'REVIEW_PAST';
    END IF;

    v_each := jsonb_build_object(
        'investorId', p_investor,
        'fundId', p_fund,
        'standing', v_standing,
        'stored', v_stored,
        'because', v_because,
        'nextReview', v_next,
        'holdHitId', v_hold_hit,
        'caseId', v_admin_case,
        'byAdministrator', v_admin_case IS NOT NULL OR (p_fund IS NOT NULL AND kyc.value_of(p_fund, 'FUND_KYC_PERFORMED_BY', p_as_of, p_knowledge) = 'ADMINISTRATOR')
    );
    IF v_worst IS NOT NULL AND kyc.standing_rank(v_worst ->> 'standing') < kyc.standing_rank(v_standing) THEN
        RETURN v_worst || jsonb_build_object('fundId', v_worst -> 'fundId', 'manager', v_each);
    END IF;
    RETURN v_each;
END;
$$;

-- Many investors at once, for the register and the pipeline.
CREATE OR REPLACE FUNCTION kyc.investor_standings(p_investors UUID[], p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS TABLE (investor_id UUID, standing JSONB)
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT i, kyc.investor_standing(i, NULL, p_as_of, p_knowledge) FROM unnest(p_investors) AS i;
$$;

-- ============================================================
-- 11. Which requirements apply (section 4.1, "Add the requirements")
-- ============================================================

-- A population's conditions as the rule interpreter takes them.
CREATE OR REPLACE FUNCTION kyc.population_conditions(p_population_filter_id UUID)
RETURNS compliance.rule_conditions[]
LANGUAGE sql STABLE
SET search_path = kyc, compliance, public, pg_temp
AS $$
    SELECT COALESCE(array_agg(
        jsonb_populate_record(NULL::compliance.rule_conditions,
            jsonb_build_object('applies_to', 'BASE', 'condition_group', 1, 'condition_order', 1,
                               'logic_operator', 'AND', 'attribute_dimension', '{}'::jsonb, 'compare_dimension', '{}'::jsonb)
            || jsonb_strip_nulls(c) || jsonb_build_object('applies_to', COALESCE(c ->> 'applies_to', 'BASE')))
        ORDER BY n), ARRAY[]::compliance.rule_conditions[])
    FROM public.population_filters AS f
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.conditions) = 'array' THEN f.conditions ELSE '[]'::jsonb END) WITH ORDINALITY AS t(c, n)
    WHERE f.id = p_population_filter_id AND NULLIF(c ->> 'attribute_code', '') IS NOT NULL;
$$;

-- The requirements a case at a due diligence level must meet: one per rule
-- for the investor, and one per rule and matching party. A rule with a
-- population applies only to the investors (or parties) its conditions match.
CREATE OR REPLACE FUNCTION kyc.requirements_for(p_investor UUID, p_due_level TEXT DEFAULT 'STANDARD', p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS TABLE (rule_code TEXT, requirement_type TEXT, party_id UUID, validity_months INTEGER, blocks_approval BOOLEAN, description TEXT)
LANGUAGE plpgsql STABLE
SET search_path = kyc, compliance, pg_temp
AS $$
DECLARE
    v_client UUID := kyc.client_of(p_investor);
    v_level INTEGER := array_position(ARRAY['SIMPLIFIED', 'STANDARD', 'ENHANCED'], COALESCE(p_due_level, 'STANDARD'));
    v_rule kyc.requirement_rules;
    v_policy kyc.policies;
    v_rating TEXT;
    v_threshold NUMERIC;
    v_smo_instead BOOLEAN;
BEGIN
    SELECT * INTO v_policy FROM kyc.policies WHERE client_id = v_client;
    v_rating := kyc.value_of(p_investor, 'INVESTOR_RISK_RATING', p_as_of, p_knowledge);
    v_threshold := CASE WHEN v_rating IN ('HIGH', 'PROHIBITED') THEN COALESCE(v_policy.high_risk_ubo_threshold_pct, 10) ELSE COALESCE(v_policy.ubo_threshold_pct, 25) END;
    -- With no owner at the threshold and no controller, the senior managing official is named instead.
    SELECT NOT EXISTS (
        SELECT 1 FROM kyc.investor_roles(p_investor, p_as_of, p_knowledge) AS r
        WHERE r.party_id IS NOT NULL
          AND (r.role_type = 'CONTROLLER' OR kyc.effective_ownership(p_investor, r.party_id, p_as_of, p_knowledge) >= v_threshold)
    ) INTO v_smo_instead;
    FOR v_rule IN SELECT * FROM kyc.requirement_rules
                  WHERE client_id = v_client AND is_active
                    AND array_position(ARRAY['SIMPLIFIED', 'STANDARD', 'ENHANCED'], from_due_level) <= v_level
                  ORDER BY display_order, rule_code LOOP
        IF v_rule.applies_to = 'INVESTOR' THEN
            IF v_rule.population_filter_id IS NULL
               OR compliance.entity_matches_condition_set(p_investor, kyc.population_conditions(v_rule.population_filter_id), 'BASE', p_as_of, p_knowledge, 'GOLDEN') THEN
                RETURN QUERY SELECT v_rule.rule_code, v_rule.requirement_type_code, NULL::uuid, v_rule.validity_months, v_rule.blocks_approval, v_rule.description;
            END IF;
        ELSE
            RETURN QUERY
            SELECT DISTINCT v_rule.rule_code, v_rule.requirement_type_code, r.party_id, v_rule.validity_months, v_rule.blocks_approval, v_rule.description
            FROM kyc.investor_roles(p_investor, p_as_of, p_knowledge) AS r
            WHERE r.party_id IS NOT NULL
              AND (v_rule.party_kind IS NULL OR kyc.value_of(r.party_id, 'KYCPARTY_KIND', p_as_of, p_knowledge) = v_rule.party_kind)
              AND (CASE WHEN cardinality(v_rule.party_roles) > 0 THEN r.role_type = ANY (v_rule.party_roles)
                        -- No roles named: the beneficial owners, by the effective ownership the policy's threshold sets, and every
                        -- controller; when there are none, the senior managing official.
                        ELSE r.role_type = 'CONTROLLER' OR kyc.effective_ownership(p_investor, r.party_id, p_as_of, p_knowledge) >= v_threshold
                             OR (v_smo_instead AND r.role_type = 'SENIOR_MANAGING_OFFICIAL') END)
              AND (v_rule.population_filter_id IS NULL
                   OR compliance.entity_matches_condition_set(r.party_id, kyc.population_conditions(v_rule.population_filter_id), 'BASE', p_as_of, p_knowledge, 'GOLDEN'));
        END IF;
    END LOOP;
END;
$$;

-- A party's effective ownership of an investor, a percent: the product of
-- direct ownership along each chain from the investor to the party, summed
-- across chains. The same rule packages/graphql/src/lib/kyc.ts draws the tree
-- with; this one is for the requirement rules and the data quality rules.
CREATE OR REPLACE FUNCTION kyc.effective_ownership(p_investor UUID, p_party UUID, p_as_of DATE, p_knowledge TIMESTAMPTZ)
RETURNS NUMERIC
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    WITH RECURSIVE roles AS (
        SELECT * FROM kyc.investor_roles(p_investor, p_as_of, p_knowledge)
        WHERE role_type IN ('OWNER', 'GENERAL_PARTNER') AND ownership_pct IS NOT NULL
    ), chain AS (
        SELECT party_id, ownership_pct / 100 AS share, ARRAY[party_id] AS seen FROM roles WHERE through_id IS NULL
        UNION ALL
        SELECT r.party_id, c.share * r.ownership_pct / 100, c.seen || r.party_id
        FROM chain AS c JOIN roles AS r ON r.through_id = c.party_id
        WHERE NOT r.party_id = ANY (c.seen) AND cardinality(c.seen) < 12
    )
    SELECT COALESCE(round(sum(share) * 100, 4), 0) FROM chain WHERE party_id = p_party;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA kyc FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA kyc TO authenticated, service_role;

-- Callable through PostgREST.
CREATE OR REPLACE FUNCTION public.kyc_assess_risk(p_investor UUID, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT kyc.assess_risk(p_investor, p_as_of, p_knowledge);
$$;

CREATE OR REPLACE FUNCTION public.kyc_investor_standings(p_investors UUID[], p_fund UUID DEFAULT NULL, p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(kyc.investor_standing(i, p_fund, p_as_of, p_knowledge)), '[]'::jsonb)
    FROM unnest(p_investors[1:500]) AS i;
$$;

CREATE OR REPLACE FUNCTION public.kyc_requirements_for(p_investor UUID, p_due_level TEXT DEFAULT 'STANDARD', p_as_of DATE DEFAULT CURRENT_DATE, p_knowledge TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = kyc, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('rule', rule_code, 'requirementType', requirement_type, 'partyId', party_id,
                                                 'validityMonths', validity_months, 'blocksApproval', blocks_approval, 'description', description)), '[]'::jsonb)
    FROM kyc.requirements_for(p_investor, p_due_level, p_as_of, p_knowledge);
$$;

REVOKE ALL ON FUNCTION public.kyc_assess_risk(UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_investor_standings(UUID[], UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.kyc_requirements_for(UUID, TEXT, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kyc_assess_risk(UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_investor_standings(UUID[], UUID, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kyc_requirements_for(UUID, TEXT, DATE, TIMESTAMPTZ) TO authenticated, service_role;

-- ============================================================
-- 12. The record types join the Funds & investors module
-- ============================================================

UPDATE tenancy.module_catalog
SET domain_codes = domain_codes || ARRAY(
        SELECT code FROM unnest(ARRAY['KYC_CASE', 'KYC_REQUIREMENT', 'KYC_PARTY', 'KYC_PARTY_ROLE', 'SCREENING_RESULT', 'SCREENING_HIT', 'AML_ALERT']) AS code
        WHERE NOT (code = ANY (domain_codes))
    )
WHERE module_code = 'funds';

INSERT INTO tenancy.client_module_grants (client_id, kind, code)
SELECT cm.client_id, 'domain', v.code
FROM tenancy.client_modules cm
CROSS JOIN unnest(ARRAY['KYC_CASE', 'KYC_REQUIREMENT', 'KYC_PARTY', 'KYC_PARTY_ROLE', 'SCREENING_RESULT', 'SCREENING_HIT', 'AML_ALERT']) AS v(code)
WHERE cm.module_code = 'funds'
ON CONFLICT (client_id, kind, code) DO NOTHING;

-- ============================================================
-- 13. What the assistant may read (section 7)
-- ============================================================

-- Until now the assistant read no restricted value at all. KYC standing,
-- cases, parties and hits are restricted to kyc.read, and the assistant must
-- answer about them for a person who holds kyc.read; identity fields
-- (kyc.pii.read) and SAR fields (kyc.sar) it must never receive. Which
-- permissions it may read under is data: tenancy.permissions.assistant_may_read.

ALTER TABLE tenancy.permissions ADD COLUMN IF NOT EXISTS assistant_may_read BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN tenancy.permissions.assistant_may_read IS
    'TRUE when the assistant, acting for a person who holds this permission, may read attribute values restricted to it. FALSE keeps them from the assistant whoever it acts for.';
UPDATE tenancy.permissions SET assistant_may_read = TRUE WHERE permission_code = 'kyc.read';

CREATE OR REPLACE FUNCTION golden_master.hidden_attribute_ids()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_ids uuid[];
    v_assistant boolean;
BEGIN
    IF tenancy.is_backend_caller() THEN
        RETURN '{}'::uuid[];
    END IF;
    v_assistant := golden_master.read_by_assistant();
    SELECT array_agg(ar.id) INTO v_ids
    FROM metadata_register.attribute_register ar
    LEFT JOIN tenancy.permissions p ON p.permission_code = ar.restricted_permission
    WHERE ar.restricted_permission IS NOT NULL
      AND ((v_assistant AND NOT COALESCE(p.assistant_may_read, FALSE))
           OR EXISTS (
               SELECT 1
               FROM tenancy.current_client_ids() AS c(client_id)
               WHERE NOT tenancy.has_permission(c.client_id, ar.restricted_permission)
           ));
    RETURN COALESCE(v_ids, '{}'::uuid[]);
END;
$$;
COMMENT ON FUNCTION golden_master.hidden_attribute_ids() IS
    'Restricted attributes the caller lacks the permission for in at least one client this session sees, and for the assistant every one whose permission is not assistant_may_read. The restricted-value policy''s first test.';

CREATE OR REPLACE FUNCTION golden_master.restricted_value_readable(p_client_id uuid, p_attribute_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, tenancy, pg_temp
AS $$
    SELECT CASE
        WHEN tenancy.is_backend_caller() THEN TRUE
        ELSE COALESCE((
            SELECT (NOT golden_master.read_by_assistant() OR COALESCE(p.assistant_may_read, FALSE))
                   AND tenancy.has_permission(p_client_id, ar.restricted_permission)
            FROM metadata_register.attribute_register ar
            LEFT JOIN tenancy.permissions p ON p.permission_code = ar.restricted_permission
            WHERE ar.id = p_attribute_id
              AND ar.restricted_permission IS NOT NULL
        ), TRUE)
    END;
$$;
COMMENT ON FUNCTION golden_master.restricted_value_readable(uuid, uuid) IS
    'TRUE when the caller may read and write values of the attribute in the client: always for an unrestricted attribute, else when they hold its restricted_permission there and, for the assistant, the permission is assistant_may_read.';

NOTIFY pgrst, 'reload schema';

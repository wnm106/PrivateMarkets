'use client';

import { DqRulesList } from '@/components/quality/DqRulesList';

/** The rules behind the data quality screen, for every member. Who may change which rule is decided by the database. */
export default function QualityRulesPage() {
  return <DqRulesList basePath="/quality/rules" />;
}

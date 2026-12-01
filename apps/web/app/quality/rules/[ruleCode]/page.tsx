'use client';

import { useParams } from 'next/navigation';
import { DqRuleEditorPage } from '@/components/quality/DqRuleEditorPage';

export default function QualityRuleDetailPage() {
  const params = useParams();
  return <DqRuleEditorPage basePath="/quality/rules" ruleCode={decodeURIComponent(params.ruleCode as string)} />;
}

'use client';

/**
 * Finish onboarding on a record's page: shown when an onboarding made this record with something still
 * to give (docs/ONBOARDING.md, "Save and finish later"). Opens the same flow on the run, on New records.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Derived } from '@/components/detail/DerivedValue';
import { loadRunsForRecord, type OnboardingRun } from '@/lib/onboarding';
import { useTemporalStore } from '@/lib/store';
import { FLOWS } from '@tapestrai/graphql/src/lib/onboarding/flows';

export function FinishOnboardingButton({ entityId }: { entityId: string }) {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [runs, setRuns] = useState<OnboardingRun[]>([]);
  useEffect(() => {
    let cancelled = false;
    void loadRunsForRecord(entityId, { asOfDate, knowledgeDate }).then((found) => { if (!cancelled) setRuns(found); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [entityId, asOfDate, knowledgeDate]);
  // A run whose gaps were all closed elsewhere has nothing left: no button.
  const run = runs.find((row) => row.toFinish > 0);
  if (!run) return null;
  const text = `Finish onboarding (${run.toFinish} to finish)`;
  return (
    <Derived name="Finish onboarding" how={() => ({ title: 'Finish onboarding', value: String(run.toFinish), formula: `${run.title}, started ${run.createdAt.slice(0, 10)}${run.createdByName ? ` by ${run.createdByName}` : ''}. Counts each required field still empty and each required related record or link not given, on the records it made, at your As Of and Known dates. Opens the ${FLOWS[run.flow].label} flow on them.` })}>
      <Link href={`/onboarding?tab=${FLOWS[run.flow].slug}&run=${run.id}`} className="btn btn-warn">{text}</Link>
    </Derived>
  );
}

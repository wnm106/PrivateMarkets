'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { graphqlQuery } from '@/lib/graphql';
import { RECORD_EXPERIENCE_QUERY, type RecordExperience } from '@/lib/experience';
import { ExperienceDesigner, NEW_EXPERIENCE_CODE } from '@/components/experiences/ExperienceDesigner';

export default function ExperienceDesignerPage() {
  const params = useParams();
  const search = useSearchParams();
  const code = decodeURIComponent(params.code as string);
  const isNew = code === NEW_EXPERIENCE_CODE;
  const [experience, setExperience] = useState<RecordExperience | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'error'>(isNew ? 'ready' : 'loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isNew) return;
    let cancelled = false;
    graphqlQuery<{ recordExperience: RecordExperience | null }, { experienceCode: string }>(
      RECORD_EXPERIENCE_QUERY, { experienceCode: code }, 'network-only',
    ).then(({ data, error: queryError }) => {
      if (cancelled) return;
      if (queryError) {
        setError(queryError.message || 'Could not load the experience.');
        setState('error');
      } else if (!data?.recordExperience) setState('missing');
      else {
        setExperience(data.recordExperience);
        setState('ready');
      }
    });
    return () => { cancelled = true; };
  }, [code, isNew]);

  if (state === 'loading') return <div className="view-fade"><div className="xp-empty">Loading the experience…</div></div>;
  if (state === 'error') return <div className="view-fade"><div className="xp-error">{error} Reload the page to try again.</div></div>;
  if (state === 'missing') {
    return (
      <div className="view-fade">
        <div className="xp-error">There is no experience {code}, or it belongs to another client.</div>
        <Link href="/admin/experiences" className="crumb-link">Back to Record Experiences</Link>
      </div>
    );
  }
  return <ExperienceDesigner key={code} initial={experience} initialAnchor={search.get('anchor') || undefined} />;
}

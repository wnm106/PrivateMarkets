'use client';

import { useEffect, useState } from 'react';
import { CommittedDateInput } from '@/components/forms/CommittedDateInput';
import { useTemporalStore } from '@/lib/store';
import { currentKnowledgeDate, getToday } from '@/lib/temporal';

export function AsOfDatePicker() {
  const { asOfDate, setAsOfDate, knowledgeDate, setKnowledgeDate } = useTemporalStore();

  // `today` must not be computed during render: the server renders this
  // component too, so doing so produced HTML that disagreed with the client
  // (historical date + Reset button on one side only) and broke hydration.
  // Leaving it null until mount keeps the server and first client render equal.
  // As Of compares with the person's own day; Known with the day the server
  // reads as "now" (UTC). See currentKnowledgeDate in lib/temporal.ts.
  const [today, setToday] = useState<string | null>(null);
  const [knownNow, setKnownNow] = useState<string | null>(null);

  useEffect(() => {
    setToday(getToday());
    setKnownNow(currentKnowledgeDate());
  }, []);

  const isNotToday = today !== null && asOfDate !== today;
  const knowledgeIsCurrent = knownNow === null || knowledgeDate === knownNow || (
    knowledgeDate.length > 10
      ? new Date(knowledgeDate).getTime() >= Date.now() - 1000
      : knowledgeDate >= knownNow
  );
  const knowledgeValue = knowledgeDate.length > 10
    ? knowledgeDate.slice(0, 16)
    : knownNow !== null && knowledgeDate < knownNow
      ? `${knowledgeDate}T23:59`
      : '';

  return (
    <div className={`as-of-date-picker ${isNotToday || !knowledgeIsCurrent ? 'as-of-date-picker--historical' : ''}`}>
      <label htmlFor="as-of-date">As Of:</label>
      <CommittedDateInput
        id="as-of-date"
        value={asOfDate}
        title="Typed dates apply when you press Enter or leave the field; Escape undoes. Choosing a day in the calendar applies it at once."
        onCommit={(value) => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(value)) setAsOfDate(value);
        }}
      />
      <label htmlFor="knowledge-date">Known:</label>
      <CommittedDateInput
        id="knowledge-date"
        type="datetime-local"
        value={knowledgeValue}
        title="Blank means what we know now. Typed times apply when you press Enter or leave the field; Escape undoes."
        onCommit={(value) => setKnowledgeDate(value || currentKnowledgeDate())}
      />
      {(isNotToday || !knowledgeIsCurrent) && today && (
        <button
          onClick={() => {
            setAsOfDate(getToday());
            setKnowledgeDate(currentKnowledgeDate());
          }}
          className="reset-date-btn"
          title="Reset to today"
        >
          Reset
        </button>
      )}
    </div>
  );
}

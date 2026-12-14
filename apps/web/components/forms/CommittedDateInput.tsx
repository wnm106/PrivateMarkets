'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

// Anything done from the keyboard (typing digits, Backspace, arrow-stepping a
// segment) stays local until Enter or leaving the field. Escape puts the last
// applied value back. Choosing a day in the calendar commits when that picker
// closes, since no key was pressed in the field for it.
export function CommittedDateInput({
  id,
  type = 'date',
  value,
  onCommit,
  className,
  title,
}: {
  id: string;
  type?: 'date' | 'datetime-local';
  value: string;
  onCommit: (value: string) => void;
  className?: string;
  title?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  // True once a key edits the field: its changes wait for Enter or blur.
  const typing = useRef(false);
  // Set by Escape so the blur that follows does not apply the draft.
  const cancelled = useRef(false);

  useEffect(() => {
    if (!focused) setDraft(value);
  }, [focused, value]);

  const commit = (next: string) => {
    if (next !== value) onCommit(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    if (event.key === 'Escape') {
      cancelled.current = true;
      event.currentTarget.blur();
      return;
    }
    if (event.key === 'Tab' || event.key === 'Shift' || event.metaKey || event.ctrlKey || event.altKey) return;
    typing.current = true;
  };

  return (
    <input
      id={id}
      type={type}
      className={className}
      title={title}
      value={draft}
      onFocus={() => setFocused(true)}
      onPointerDown={() => {
        typing.current = false;
      }}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (!typing.current) commit(next);
      }}
      onBlur={(event) => {
        const input = event.currentTarget;
        const skip = cancelled.current || input.validity.badInput;
        typing.current = false;
        cancelled.current = false;
        setFocused(false);
        // A half-typed date reads as '' with badInput set: put the applied
        // value back rather than treating it as "cleared".
        if (skip) {
          setDraft(value);
          return;
        }
        commit(input.value);
      }}
      onKeyDown={onKeyDown}
    />
  );
}

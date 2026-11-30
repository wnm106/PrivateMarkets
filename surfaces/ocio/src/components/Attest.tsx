'use client';

import { ATTEST, type AttestKey } from '../lib/data';
import { attestState } from '../lib/eligibility';
import { useInputInspect, type BindTarget } from './common';

/**
 * One deal-specific attestation, chosen from its list. Right-click opens its sources when it
 * is held on a record. Its colour says cleared, pending or failed.
 */
export function AttestSelect({ k, value, bind, editable, label, onChange }: {
  k: AttestKey;
  value: string | null;
  bind: BindTarget | null;
  editable: boolean;
  /** For the screen reader: whose attestation this is. */
  label: string;
  onChange: (value: string) => void;
}) {
  const def = ATTEST.find((a) => a.key === k)!;
  const inspect = useInputInspect(bind, value || undefined);
  const state = attestState(k, value);
  return (
    <select
      className={`x-att ${state}`}
      value={value || ''}
      disabled={!editable}
      aria-label={`${label}: ${def.label}`}
      title={`${def.label}${bind ? ': right-click for sources' : ''}`}
      data-attr={bind ? bind.code : undefined}
      onMouseDown={inspect.onMouseDown as never}
      onContextMenu={inspect.onContextMenu as never}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Not taken</option>
      {def.values.map((v) => <option key={v} value={v}>{v}</option>)}
    </select>
  );
}

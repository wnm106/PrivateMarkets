'use client';

import { useEffect, useRef, useState } from 'react';
import { clearGraphqlCache, graphqlClient } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import {
  CHOOSE_VIEW_SCOPE_MUTATION,
  MY_VIEW_SCOPE_QUERY,
  gapNotice,
  pickerValue,
  scopeLabel,
  type MyViewScope,
} from '@/lib/view-scopes';

/**
 * Which records the lists show: the person's roles' default scope, one of the
 * client's scopes, or every record. A lens, not a barrier: it narrows lists of
 * the entity types a scope covers, never what is computed (lib/view-scopes.ts).
 * Shown only in a client that has scopes, or for a person who has one in force.
 */
export function ViewScopePicker() {
  const [my, setMy] = useState<MyViewScope | null>(null);
  // The pick shows at once, while it is saved and the lists read again behind it.
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bumpViewScope = useTemporalStore((state) => state.bumpViewScope);
  const latest = useRef(0);

  useEffect(() => {
    let live = true;
    graphqlClient.query(MY_VIEW_SCOPE_QUERY, {}, { requestPolicy: 'network-only' }).toPromise().then((result) => {
      if (live && result.data?.myViewScope) setMy(result.data.myViewScope);
    });
    return () => { live = false; };
  }, []);

  if (!my || (!my.options.length && my.everyRecord)) return null;

  const choose = async (value: string) => {
    setPicked(value);
    setError(null);
    const request = ++latest.current;
    const variables = value === 'all' ? { everyRecord: true } : value === 'default' ? {} : { scopeId: value };
    const result = await graphqlClient.mutation(CHOOSE_VIEW_SCOPE_MUTATION, variables).toPromise();
    // A later pick wins; an earlier one finishing late changes nothing.
    if (request !== latest.current) return;
    if (result.error || !result.data?.chooseViewScope) {
      setError(result.error?.message ?? 'Could not change the scope.');
      setPicked(null);
      return;
    }
    // The lists on screen were read with the old scope. Drop the cached answers and
    // tell the screens to read them again; the page itself stays as it is.
    setMy(result.data.chooseViewScope);
    setPicked(null);
    clearGraphqlCache();
    bumpViewScope();
  };

  const notice = gapNotice(my);
  // While a pick is saved, the highlight follows the pick, not the old scope.
  const narrowed = picked === null || picked === 'default' ? !my.everyRecord : picked !== 'all';
  const title = [
    narrowed
      ? `Lists of ${[...new Set(my.inForce.flatMap((s) => s.domainCodes))].join(', ')} show ${scopeLabel(my)} only. Records' own pages, totals and compliance still count every record.`
      : 'Lists show every record.',
    notice,
    error,
  ].filter(Boolean).join(' ');

  return (
    <div className={`view-scope-picker${narrowed ? ' view-scope-picker--narrowed' : ''}`} title={title}>
      <label htmlFor="view-scope">Scope:</label>
      <select
        id="view-scope"
        value={picked ?? pickerValue(my)}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="default">{my.source === 'CHOICE' ? 'My default' : `My default: ${scopeLabel(my)}`}</option>
        <option value="all">Every record</option>
        {my.options.map((scope) => (
          <option key={scope.id} value={scope.id}>{scope.scopeName}</option>
        ))}
      </select>
      {(notice || error) && <span className="view-scope-picker__warn" aria-label={notice || error || ''}>!</span>}
    </div>
  );
}

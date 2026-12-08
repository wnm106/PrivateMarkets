'use client';

import { useEffect, useRef, useState } from 'react';
import { clearGraphqlCache, frameQuery, graphqlClient } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { useViewScopePick } from '@/lib/view-scope-pick';
import { useFollowStore } from '@/lib/follow-store';
import {
  MY_FOLLOWS,
  MY_VIEW_SCOPE_QUERY,
  SET_FAVORITE_VIEW_SCOPE_MUTATION,
  favoriteValue,
  favoriteVariables,
  followedSummary,
  gapNotice,
  pickerValue,
  scopeLabel,
  type MyViewScope,
} from '@/lib/view-scopes';

const ALL = 'ALL';

/** What is in force, as one string, to tell whether the lists must be read again. */
const inForceKey = (my: MyViewScope | null) => (my?.everyRecord ? ALL : (my?.inForce ?? []).map((s) => s.id).sort().join(','));

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z" />
    </svg>
  );
}

/**
 * Which records the lists show. A lens, not a barrier: it narrows lists of the
 * entity types a scope covers, never what is computed (lib/view-scopes.ts).
 *
 * Picking a row changes the scope for this visit only (lib/view-scope-pick.ts).
 * The star on a row makes it the person's favorite, which the app opens with
 * on every clean load; with no favorite it opens with their roles' default,
 * else every record. My Follows is listed for everyone: it keeps the records
 * the person follows, so following or unfollowing a record while it is in
 * force reads the lists again. Shown whenever the person works in one client.
 */
export function ViewScopePicker() {
  const [my, setMy] = useState<MyViewScope | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pick = useViewScopePick((state) => state.pick);
  const setPick = useViewScopePick((state) => state.setPick);
  const bumpViewScope = useTemporalStore((state) => state.bumpViewScope);
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  const read = async () => {
    const request = ++latest.current;
    // The picker's own label: read after the page's data, never ahead of it.
    const result = await frameQuery<{ myViewScope: MyViewScope }>('view-scope:mine', 0, MY_VIEW_SCOPE_QUERY, {}, { fresh: true });
    if (request === latest.current && result.data?.myViewScope) setMy(result.data.myViewScope);
  };

  useEffect(() => { void read(); }, []);

  // My Follows is worked out from what the person follows: when that changes while
  // it is in force, the lists on screen are read again. A read of the same follows
  // (pages read them on every visit) changes nothing.
  const followsInForce = (pick ?? pickerValue(my)) === MY_FOLLOWS;
  const followed = useFollowStore((state) => (state.byEntity ? Object.keys(state.byEntity).sort().join(',') : null));
  const lastFollowed = useRef<string | null>(null);
  useEffect(() => {
    const before = lastFollowed.current;
    lastFollowed.current = followed;
    if (followed === null || before === null || before === followed || !followsInForce) return;
    clearGraphqlCache();
    bumpViewScope();
    void read();
  }, [followed, followsInForce, bumpViewScope]);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!my || !my.clientId) return null;

  // The lists on screen were read with the old scope. Drop the cached answers and
  // tell the screens to read them again; the page itself stays as it is.
  const reread = () => {
    clearGraphqlCache();
    bumpViewScope();
  };

  const choose = (value: string) => {
    setOpen(false);
    setError(null);
    if (value === (pick ?? pickerValue(my))) return;
    setPick(value);
    reread();
    void read();
  };

  const toggleFavorite = async (value: string) => {
    setError(null);
    setSaving(true);
    // Starring keeps the lists as they are: with no pick yet, the one in force becomes the pick.
    const shown = pick ?? pickerValue(my);
    if (!pick && shown) setPick(shown);
    const unstar = favoriteValue(my) === value;
    const variables = unstar ? {} : favoriteVariables(value);
    const before = inForceKey(my);
    const request = ++latest.current;
    const result = await graphqlClient.mutation(SET_FAVORITE_VIEW_SCOPE_MUTATION, variables).toPromise();
    setSaving(false);
    if (request !== latest.current) return;
    const next: MyViewScope | undefined = result.data?.setFavoriteViewScope;
    if (result.error || !next) {
      setError(result.error?.message ?? 'Could not save your favorite.');
      return;
    }
    setMy(next);
    if (inForceKey(next) !== before) reread();
  };

  const current = pick ?? pickerValue(my);
  const favorite = favoriteValue(my);
  const notice = gapNotice(my);
  const narrowed = current !== ALL && !(current === null && my.everyRecord);
  const followsName = my.systemScopes?.find((s) => s.code === MY_FOLLOWS)?.name ?? 'My Follows';
  const label = current === ALL
    ? 'Every record'
    : current === MY_FOLLOWS
      ? followsName
      : my.options.find((s) => s.id === current)?.scopeName ?? scopeLabel(my);
  const domains = [...new Set(my.inForce.flatMap((s) => s.domainCodes))];
  const title = [
    current === MY_FOLLOWS
      ? followedSummary(my)
      : narrowed && domains.length
        ? `Lists of ${domains.join(', ')} show ${label} only.`
        : null,
    narrowed ? 'Records\' own pages, totals and compliance still count every record.' : 'Lists show every record.',
    notice,
    error,
  ].filter(Boolean).join(' ');

  const rows: Array<{ value: string; name: string; hint?: string }> = [
    { value: ALL, name: 'Every record' },
    ...(my.systemScopes ?? []).map((s) => ({ value: s.code, name: s.name, hint: s.description })),
    ...my.options.map((s) => ({ value: s.id, name: s.scopeName, hint: s.description ?? undefined })),
  ];

  return (
    <div className={`view-scope-picker${narrowed ? ' view-scope-picker--narrowed' : ''}`} ref={box}>
      <button
        type="button"
        className="view-scope-picker__button"
        onClick={() => setOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title}
      >
        {narrowed && (
          <span className="view-scope-picker__filter" aria-hidden>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18l-7 8.5V19l-4 1.5v-7z" /></svg>
          </span>
        )}
        <span className="view-scope-picker__label">Scope:</span>
        <span className="view-scope-picker__value">{label}</span>
        {favorite !== null && favorite === current && (
          <span className="view-scope-picker__star-mark" aria-label="Your favorite"><StarIcon filled /></span>
        )}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {(notice || error) && <span className="view-scope-picker__warn" title={notice || error || ''} aria-label={notice || error || ''}>!</span>}

      {open && (
        <div className="view-scope-menu" role="dialog" aria-label="Scope">
          <ul className="view-scope-menu__list">
            {rows.map((row) => {
              const isCurrent = row.value === current;
              const isFavorite = row.value === favorite;
              return (
                <li key={row.value} className={`view-scope-menu__row${isCurrent ? ' is-current' : ''}`}>
                  <button
                    type="button"
                    className="view-scope-menu__pick"
                    onClick={() => choose(row.value)}
                    aria-current={isCurrent ? 'true' : undefined}
                    title={row.hint}
                  >
                    <span className="view-scope-menu__check" aria-hidden>
                      {isCurrent && (
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                      )}
                    </span>
                    <span>{row.name}</span>
                  </button>
                  <button
                    type="button"
                    className={`view-scope-menu__star${isFavorite ? ' is-favorite' : ''}`}
                    onClick={() => toggleFavorite(row.value)}
                    disabled={saving}
                    aria-pressed={isFavorite}
                    aria-label={isFavorite ? `Unstar ${row.name}` : `Star ${row.name} as your favorite`}
                    title={isFavorite ? 'Your favorite: the app opens with it. Click to unstar.' : 'Make this your favorite: the app opens with it.'}
                  >
                    <StarIcon filled={isFavorite} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

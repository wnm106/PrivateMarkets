'use client';

import { useFollowStore } from '@/lib/follow-store';

/** A bell that follows one entity, or stops following it. The page loads the follows once. */
export function FollowButton({ entityId, name }: { entityId: string; name: string }) {
  const followed = useFollowStore((state) => Boolean(state.byEntity?.[entityId]));
  const ready = useFollowStore((state) => state.byEntity !== null);
  const busy = useFollowStore((state) => Boolean(state.busy[entityId]));
  const toggle = useFollowStore((state) => state.toggle);
  const what = name || 'this entity';

  return (
    <button
      type="button"
      className={`follow-btn${followed ? ' is-followed' : ''}`}
      aria-pressed={followed}
      aria-label={`Follow ${what}`}
      title={!ready ? 'Follows are not loaded' : followed ? `Following ${what}. Click to stop.` : `Follow ${what}`}
      disabled={!ready || busy}
      onClick={(event) => {
        event.stopPropagation();
        void toggle(entityId);
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path
          d="M6 9a6 6 0 0 1 12 0c0 5.5 2.5 7.5 2.5 7.5h-17S6 14.5 6 9z"
          fill={followed ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="M10 20a2.2 2.2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </button>
  );
}

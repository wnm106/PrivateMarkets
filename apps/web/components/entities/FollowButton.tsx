'use client';

import { useFollowStore } from '@/lib/follow-store';

/** A star that follows one entity, or stops following it. The page loads the follows once. */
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
          d="M12 3.2l2.7 5.5 6.1.9-4.4 4.3 1 6-5.4-2.9-5.4 2.9 1-6-4.4-4.3 6.1-.9z"
          fill={followed ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

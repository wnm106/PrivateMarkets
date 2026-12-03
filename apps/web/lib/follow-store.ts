import { create } from 'zustand';
import { graphqlMutation, graphqlQuery } from './graphql';
import { ENTITY_FOLLOWS_QUERY, FOLLOW_ENTITY, followInput, followsByEntity, UNFOLLOW_ENTITY, type EntityFollow } from './follows';

/** One copy of the caller's follows, so every follow icon on a page agrees. */
interface FollowState {
  /** Entity id to follow id. Null until read, so no icon claims "not followed" before it is known. */
  byEntity: Record<string, string> | null;
  busy: Record<string, boolean>;
  error: string;
  load: () => Promise<void>;
  toggle: (entityId: string) => Promise<void>;
}

let loading: Promise<void> | null = null;

/** The server's own words, without the client library's "[GraphQL]" prefix. */
function said(error: { graphQLErrors?: Array<{ message?: string }>; message?: string } | undefined): string {
  return error?.graphQLErrors?.[0]?.message || error?.message || '';
}

export const useFollowStore = create<FollowState>((set, get) => ({
  byEntity: null,
  busy: {},
  error: '',

  load: () => {
    // Pages ask on every visit, since follows also change on the Assistant page. One read serves all who ask at once.
    loading ??= graphqlQuery<{ assistantFollows: EntityFollow[] }>(ENTITY_FOLLOWS_QUERY, {}, 'network-only')
      .then((result) => {
        if (result.error || !result.data) set({ byEntity: null, error: said(result.error) || 'What you follow could not be read.' });
        else set({ byEntity: followsByEntity(result.data.assistantFollows), error: '' });
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  },

  toggle: async (entityId) => {
    const { byEntity, busy } = get();
    if (!byEntity || busy[entityId]) return;
    const followId = byEntity[entityId];
    set((state) => ({ busy: { ...state.busy, [entityId]: true }, error: '' }));
    let error = '';
    if (followId) {
      const result = await graphqlMutation<{ deleteAssistantFollow: { success: boolean; errors: Array<{ message: string }> } }>(UNFOLLOW_ENTITY, { id: followId });
      const removed = result.data?.deleteAssistantFollow;
      if (result.error || !removed?.success) error = removed?.errors[0]?.message || said(result.error) || 'That follow could not be removed.';
      else {
        set((state) => {
          const next = { ...state.byEntity };
          delete next[entityId];
          return { byEntity: next };
        });
      }
    } else {
      const result = await graphqlMutation<{ saveAssistantFollow: { follow: EntityFollow | null; errors: Array<{ message: string }> } }>(FOLLOW_ENTITY, {
        input: followInput(entityId),
      });
      const saved = result.data?.saveAssistantFollow;
      if (result.error || !saved?.follow) error = saved?.errors[0]?.message || said(result.error) || 'That could not be followed.';
      else {
        const id = saved.follow.id;
        set((state) => ({ byEntity: { ...state.byEntity, [entityId]: id } }));
      }
    }
    set((state) => ({ busy: { ...state.busy, [entityId]: false }, error }));
    // Another page may have changed it first, so show what is really followed.
    if (error) {
      await get().load();
      set({ error });
    }
  },
}));

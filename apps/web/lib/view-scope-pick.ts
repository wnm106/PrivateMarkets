import { create } from 'zustand';

/**
 * The view scope picked in the top bar for this visit: a scope id, ALL for
 * every record, or null for no pick (the person's favorite, else their roles'
 * defaults). Held in memory only, so a clean load of the app starts on the
 * favorite again. Every request to the API carries it (viewScopeHeaders), and
 * the server reads it with public.view_scope_for_caller (docs/VIEW_SCOPES.md).
 */
interface ViewScopePickState {
  pick: string | null;
  setPick: (pick: string | null) => void;
}

export const useViewScopePick = create<ViewScopePickState>((set) => ({
  pick: null,
  setPick: (pick) => set({ pick }),
}));

/** The header that carries this visit's pick, or none. */
export function viewScopeHeaders(): Record<string, string> {
  const pick = useViewScopePick.getState().pick;
  return pick ? { 'X-View-Scope': pick } : {};
}

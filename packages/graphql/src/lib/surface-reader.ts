import type { SupabaseClient } from '@supabase/supabase-js';
import type { Context, DataLoaders } from '../context';
import { surfaceResolvers } from '../resolvers/surface';
import { loadFundSurface } from './fund-surface';
import { FUND_TAB_INFO, fundTabs, type SurfaceTab } from './fund-surface-tabs';

/**
 * A surface's tabs for a record the user may not have open.
 *
 * The surface rules pick the surface and which of its tabs the record gets, the
 * same rules the page reads. The tabs are built by the surface's own tab builder,
 * the one its page publishes as the screen data, so the assistant reads the same
 * story whether or not the page is open. See docs/SURFACE_TABS.md.
 */

interface ReadDates {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
}

/** Builds every tab of one surface for one record. `open` is the panel keys the surface rules render. */
type SurfaceTabReader = (supabase: SupabaseClient, entityId: string, open: ReadonlySet<string>, dates: ReadDates) => Promise<Record<string, SurfaceTab>>;

interface ReadableSurface {
  /** Every tab the surface can have, for the tool's description. */
  tabs: Record<string, Omit<SurfaceTab, 'data'>>;
  read: SurfaceTabReader;
}

/** The surfaces whose tabs can be built on the server, by surface code. */
const READABLE: Record<string, ReadableSurface> = {
  FUND_SURFACE: {
    tabs: FUND_TAB_INFO,
    read: async (supabase, entityId, open, dates) =>
      fundTabs(await loadFundSurface(supabase, entityId, dates.asOfDate, dates.knowledgeDate), open),
  },
};

/** One line per readable surface and its tabs, for the tool description. */
export function readableSurfaceIndex(): string {
  return Object.values(READABLE)
    .map((surface) => Object.entries(surface.tabs).map(([key, tab]) => `${key} (${tab.label}): ${tab.purpose}`).join(' '))
    .join('\n');
}

export interface SurfaceRead {
  found: boolean;
  surface?: string;
  subject?: string;
  note?: string;
  /** Every tab the record gets: key, label and purpose. */
  available?: Array<{ key: string; label: string; purpose: string }>;
  /** The tabs read, with their data. */
  tabs?: Record<string, SurfaceTab>;
}

/** The resolver context for a call made as `supabase`'s user. Surface resolution reads only the client and the user. */
async function contextFor(supabase: SupabaseClient): Promise<Context> {
  const { data } = await supabase.auth.getUser();
  const user = data.user ? { id: data.user.id, email: data.user.email ?? '' } : null;
  return {
    supabase,
    supabaseAdmin: null,
    user,
    requestId: 'read_surface',
    loaders: {} as DataLoaders,
  } as unknown as Context;
}

function wanted(requested: string[] | undefined, tabs: Record<string, SurfaceTab>): { keys: string[]; unknown: string[] } {
  if (!requested?.length) return { keys: Object.keys(tabs), unknown: [] };
  const byName = new Map<string, string>();
  for (const [key, tab] of Object.entries(tabs)) {
    byName.set(key.toLowerCase(), key);
    byName.set(tab.label.toLowerCase(), key);
  }
  const keys: string[] = [];
  const unknown: string[] = [];
  for (const name of requested) {
    const key = byName.get(String(name).trim().toLowerCase());
    if (key) {
      if (!keys.includes(key)) keys.push(key);
    } else {
      unknown.push(String(name));
    }
  }
  return { keys, unknown };
}

export async function readEntitySurface(
  supabase: SupabaseClient,
  input: { entityId: string; tabs?: string[] } & ReadDates,
): Promise<SurfaceRead> {
  const entityId = String(input.entityId || '').trim();
  if (!entityId) return { found: false, note: 'Give the record id (entityId). Find it with search_entities.' };

  const context = await contextFor(supabase);
  const resolution = await surfaceResolvers.Query.entitySurface(null, { entityId }, context);
  if (!resolution) {
    return { found: false, note: 'No surface is set up for this kind of record. Answer from its attributes and related records instead.' };
  }

  const readable = READABLE[resolution.surfaceCode];
  if (!readable) {
    return {
      found: false,
      surface: resolution.surfaceName,
      subject: resolution.subjectName,
      note: `The ${resolution.surfaceName} cannot be read here yet. Answer from the record's attributes and related records, and say the answer is not from the surface.`,
    };
  }

  const open = new Set(
    resolution.pages
      .filter((page: { status: string; panelKey?: string | null }) => page.status === 'RENDERED' && page.panelKey)
      .map((page: { panelKey?: string | null }) => page.panelKey as string),
  );
  const all = await readable.read(supabase, entityId, open, { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate });
  const { keys, unknown } = wanted(input.tabs, all);

  const notes = [
    resolution.mountSurfaceCode
      ? `In the app this record opens on another surface (${resolution.mountSurfaceCode}), which cannot be read here yet. These are the ${resolution.surfaceName}'s tabs for the same record.`
      : null,
    unknown.length ? `No tab named ${unknown.join(', ')}. The available tabs are listed.` : null,
  ].filter((note): note is string => Boolean(note));

  return {
    found: true,
    surface: resolution.surfaceName,
    subject: resolution.subjectName,
    ...(notes.length ? { note: notes.join(' ') } : {}),
    available: Object.entries(all).map(([key, tab]) => ({ key, label: tab.label, purpose: tab.purpose })),
    tabs: Object.fromEntries(keys.map((key) => [key, all[key]])),
  };
}

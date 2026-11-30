import { cookies } from 'next/headers';
import { mapHomeLayout } from '@tapestrai/graphql/src/resolvers/home';
import { HOME_SHAPE_COOKIE, parseHomeShape, type HomeShape } from '@/lib/home-shape';
import { supabaseServerClient } from '@/lib/supabase-server';

/**
 * What the home page needs before its first paint: which sections and pins the
 * person chose, and how tall the sections were last time. With both, the page is
 * drawn in its final arrangement and the data fills it in.
 */

/** Null when it cannot be read here; the page then asks for it from the browser. */
export async function loadHomeLayout() {
  const supabase = await supabaseServerClient();
  const { data, error } = await supabase.rpc('home_layout_get');
  return error ? null : mapHomeLayout(data || null);
}

export async function loadHomeShape(): Promise<HomeShape> {
  return parseHomeShape((await cookies()).get(HOME_SHAPE_COOKIE)?.value);
}

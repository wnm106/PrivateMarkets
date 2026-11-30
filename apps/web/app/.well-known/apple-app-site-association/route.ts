import { appleAppSiteAssociation } from '@/lib/native-shell';

/**
 * Ties the iOS app (mobile/) to this domain. iOS reads it when the app is
 * installed. It lets the app use passkeys saved for this site, and lets
 * links to this site open in the app. APPLE_APP_IDS is the app's
 * "<Team ID>.<bundle identifier>", comma-separated if there are several.
 * Unset, there is no app and the page is not found.
 */

export const dynamic = 'force-dynamic';

export function GET(): Response {
  const body = appleAppSiteAssociation(process.env.APPLE_APP_IDS);
  if (!body) return new Response('Not found', { status: 404 });
  return Response.json(body, { headers: { 'Cache-Control': 'public, max-age=3600' } });
}

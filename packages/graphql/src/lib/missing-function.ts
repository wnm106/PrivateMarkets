/**
 * Whether a PostgREST call failed only because the database does not have the function
 * yet (a migration not applied there), so the caller can use the older one instead.
 */
export function isMissingFunction(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message || '');
}

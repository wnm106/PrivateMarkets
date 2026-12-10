import { ENTER_CLIENT_MUTATION, graphqlClient } from '@/lib/graphql';

/** Where a sign-in lands when it enters a client: that client's home. */
export const CLIENT_HOME_PATH = '/';

/**
 * Enter one of your own clients, as if you had just signed in to it. There is
 * no other way into a client: you need your own account in it (support mode,
 * which viewed any client as staff, is retired). The database rebinds this
 * sign-in to the client (tenancy.enter_client) and refuses one you have no
 * account in, or whose second-factor rule this sign-in has not met.
 *
 * On success nothing from the previous client is kept: this tab's session
 * state is cleared and the page loads the client's home from scratch, so every
 * screen, cache and open record starts again in the new client. Returns the
 * message to show when the switch was refused.
 */
export async function changeClient(clientId: string): Promise<string | null> {
  const result = await graphqlClient.mutation(ENTER_CLIENT_MUTATION, { clientId }).toPromise();
  const answer = result.data?.enterClient;
  const message = answer?.errors?.[0]?.message || result.error?.graphQLErrors?.[0]?.message || result.error?.message;
  if (message || !answer?.success) return message || 'The client could not be opened.';
  openClientHome();
  return null;
}

/** A fresh start in the client this sign-in is now in: no tab state, no history to go back to. */
export function openClientHome(): void {
  try {
    window.sessionStorage.clear();
  } catch {
    /* Without storage there is nothing to clear. */
  }
  window.location.replace(CLIENT_HOME_PATH);
}

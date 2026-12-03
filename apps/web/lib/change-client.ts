import { graphqlClient, START_IMPERSONATION_MUTATION, STOP_IMPERSONATION_MUTATION } from '@/lib/graphql';

/**
 * Support mode is the one way to change client in the browser: start it for a
 * client, or leave it with null. Either changes what every query returns, so
 * the page reloads. Returns the message to show when the change was refused.
 */
export async function changeClient(clientId: string | null): Promise<string | null> {
  const result = clientId
    ? await graphqlClient.mutation(START_IMPERSONATION_MUTATION, { clientId, reason: 'support' }).toPromise()
    : await graphqlClient.mutation(STOP_IMPERSONATION_MUTATION, {}).toPromise();
  const answer = clientId ? result.data?.startImpersonation : result.data?.stopImpersonation;
  const message = answer?.errors?.[0]?.message || result.error?.graphQLErrors?.[0]?.message || result.error?.message;
  if (message || !answer?.success) return message || 'The client could not be changed.';
  window.location.reload();
  return null;
}

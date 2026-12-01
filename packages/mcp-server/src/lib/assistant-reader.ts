/**
 * The header every database client the assistant reads through sends. Row
 * security treats each restricted attribute (a date of birth, an ID number, a
 * suspicious activity report) as hidden for a request that carries it, whoever
 * the assistant acts for (golden_master.read_by_assistant, in
 * supabase/migrations/20261130120000_restricted_attributes.sql). Sending it can
 * only hide values, so a caller cannot use it to see more.
 */
export const ASSISTANT_READER_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Tapestrai-Reader': 'assistant',
});

/** The headers for a client that acts as the person with this token, on the assistant's behalf. */
export function assistantHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...ASSISTANT_READER_HEADERS };
}

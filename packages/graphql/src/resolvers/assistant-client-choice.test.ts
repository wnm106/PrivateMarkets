import { describe, expect, it } from 'vitest';
import { assistantResolvers, CLIENT_NOT_CHOSEN } from './assistant';

// What ops.assistant_client raises when the session sees more than one client.
const refusal = {
  code: '22023',
  message: 'The assistant keeps one brief per client. This session can see more than one client, so it cannot tell which brief is yours.',
};

function context(error: { code?: string; message: string } | null) {
  return { supabase: { rpc: async () => ({ data: null, error }) } } as never;
}

describe('a session that sees two clients', () => {
  it('reads follows with a plain message, coded CLIENT_NOT_CHOSEN', async () => {
    const read = assistantResolvers.Query.assistantFollows(undefined, undefined, context(refusal));
    await expect(read).rejects.toMatchObject({ message: CLIENT_NOT_CHOSEN, extensions: { code: 'CLIENT_NOT_CHOSEN' } });
  });

  it('refuses a follow with the same message', async () => {
    const saved = await assistantResolvers.Mutation.deleteAssistantFollow(undefined, { id: 'f1' }, context(refusal));
    expect(saved).toEqual({ success: false, errors: [{ field: null, message: CLIENT_NOT_CHOSEN, code: 'CLIENT_NOT_CHOSEN' }] });
  });

  it('passes any other failure through unchanged', async () => {
    const other = { code: '42501', message: 'Sign in to use the assistant' };
    await expect(assistantResolvers.Query.assistantFollows(undefined, undefined, context(other))).rejects.toBe(other);
  });
});

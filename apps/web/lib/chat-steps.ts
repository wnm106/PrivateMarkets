import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Keeps each tool step of an assistant turn in ops.chat_steps as it starts and as it ends.
 * The turn's chat_messages row is written only when the turn finishes, so without this a
 * turn that stops midway (the Worker ran out of memory, say) leaves no record of what it ran.
 * A step that cannot be kept never stops the turn.
 */
export interface ChatStepLog {
  start(step: number, tool: string, args: unknown): Promise<void>;
  end(step: number, tool: string, status: 'done' | 'error' | 'held', error: string | null, resultChars: number | null): Promise<void>;
}

/** Arguments longer than this are kept as a preview. */
const MAX_ARGS_CHARS = 4000;

export function stepArgs(args: unknown): Record<string, unknown> {
  const value = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : { value: args ?? null };
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return { unreadable: true };
  }
  return text.length <= MAX_ARGS_CHARS ? value : { truncated: true, preview: text.slice(0, MAX_ARGS_CHARS) };
}

export function chatStepLog(
  supabase: SupabaseClient,
  turn: { turnId: string | null; conversationId: string | null; clientId: string | null },
): ChatStepLog {
  const record = async (params: Record<string, unknown>) => {
    if (!turn.turnId) return;
    try {
      const { error } = await supabase.rpc('record_chat_step', {
        p_turn_id: turn.turnId,
        p_conversation_id: turn.conversationId,
        p_client_id: turn.clientId,
        ...params,
      });
      if (error) console.warn('[Chat API] Could not keep a chat step:', error.message);
    } catch (error) {
      console.warn('[Chat API] Could not keep a chat step:', error);
    }
  };
  return {
    start: (step, tool, args) => record({ p_step: step, p_tool: tool, p_args: stepArgs(args), p_status: 'running' }),
    end: (step, tool, status, error, resultChars) =>
      record({ p_step: step, p_tool: tool, p_args: null, p_status: status, p_error: error, p_result_chars: resultChars }),
  };
}

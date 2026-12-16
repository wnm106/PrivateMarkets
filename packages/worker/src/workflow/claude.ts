import Anthropic from '@anthropic-ai/sdk';
import { invokeAgent } from '@tapestrai/mcp-server/src/agent/harness';
import { EFFORTS, refusalFallback, type Effort } from '@tapestrai/graphql/src/lib/workflow-models';
import type { AgentModel, ModelAttachment, ModelToolCall, ModelToolResult, ModelTurn } from './agent';

/**
 * Claude as the model behind an agent step.
 *
 * A step names its own model and how hard it thinks. A step that names neither
 * runs on WORKFLOW_AGENT_MODEL, or claude-opus-5-5, at WORKFLOW_AGENT_EFFORT
 * (default high: these steps decide what a person is asked to approve).
 * Thinking is adaptive on every model.
 *
 * When the model declines a request, the API re-runs it on a fallback model
 * (fallbacks: "default") rather than failing the step. Haiku has no fallback,
 * so a step on Haiku that is declined fails and says why.
 */

/** What a step chose. Anything left out falls back to the worker's settings. */
export interface ClaudeChoice {
  model?: string | null;
  effort?: Effort | null;
}

function defaultEffort(): Effort {
  const value = (process.env.WORKFLOW_AGENT_EFFORT || 'high').toLowerCase() as Effort;
  return EFFORTS.includes(value) ? value : 'high';
}

/** What a person reading the failed step should do about a model error. */
export function explain(error: unknown): Error {
  // The SDK says this, as a plain Error, before sending anything when no key is set.
  if (error instanceof Error && !(error instanceof Anthropic.APIError) && /could not resolve authentication method/i.test(error.message)) {
    return new Error('No Anthropic key is set where the worker runs. Set ANTHROPIC_API_KEY for the worker, then retry the run: it continues from this step.');
  }
  if (error instanceof Anthropic.AuthenticationError) return new Error('The Anthropic key was rejected. Check ANTHROPIC_API_KEY for the worker.');
  if (error instanceof Anthropic.PermissionDeniedError) return new Error(`This Anthropic key cannot use the model. ${error.message}`);
  if (error instanceof Anthropic.RateLimitError) return new Error('The model is rate limited right now. Retry the run in a few minutes.');
  if (error instanceof Anthropic.BadRequestError) return new Error(`The model rejected the request. ${error.message}`);
  if (error instanceof Anthropic.APIConnectionError) return new Error('The model could not be reached. Retry the run.');
  if (error instanceof Anthropic.APIError) return new Error(`The model returned an error (${error.status ?? 'no status'}). ${error.message}`);
  return error instanceof Error ? error : new Error(String(error));
}

/** A picture or PDF as the API takes it inside a tool result. */
export function attachmentBlock(attachment: ModelAttachment): Anthropic.Beta.BetaImageBlockParam | Anthropic.Beta.BetaRequestDocumentBlock {
  return attachment.kind === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: attachment.mediaType, data: attachment.data } }
    : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: attachment.data } };
}

/** The text alone when the result carries no file, so a result without one is sent exactly as before. */
export function toolResultContent(result: ModelToolResult): string | Array<Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam | Anthropic.Beta.BetaRequestDocumentBlock> {
  if (!result.attachments || result.attachments.length === 0) return result.content;
  return [{ type: 'text', text: result.content }, ...result.attachments.map(attachmentBlock)];
}

export function claudeModel(client: Anthropic = new Anthropic(), choice: ClaudeChoice = {}): AgentModel {
  const model = choice.model || process.env.WORKFLOW_AGENT_MODEL || 'claude-opus-5-5';
  const effort = choice.effort || defaultEffort();
  const fallback = refusalFallback(model);
  return {
    provider: 'claude',
    model,
    // A thinking block is bound to the tools it was written with: change them and the next request is refused.
    fixedTools: true,
    userMessage: (text): Anthropic.Beta.BetaMessageParam => ({ role: 'user', content: text }),
    // Every result of one turn goes back in a single message.
    resultMessage: (results): Anthropic.Beta.BetaMessageParam => ({
      role: 'user',
      content: results.map(
        (result): Anthropic.Beta.BetaToolResultBlockParam => ({
          type: 'tool_result',
          tool_use_id: result.call.id,
          content: toolResultContent(result),
          ...(result.isError ? { is_error: true } : {}),
        }),
      ),
    }),
    async turn(system, tools, messages): Promise<ModelTurn> {
      const { response } = await invokeAgent<Anthropic.Beta.BetaMessage>({
        provider: 'claude',
        model,
        feature: 'workflow',
        activity: 'workflow.agent',
        execute: async () => {
          try {
            return await client.beta.messages.create({
              model,
              max_tokens: 16000,
              ...(fallback ? { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const } : {}),
              // Summarized so the audit log keeps the thinking. Omitted is the default and sends empty blocks.
              thinking: { type: 'adaptive', display: 'summarized' },
              output_config: { effort },
              // Caches the prompt up to the newest message, so each round only pays for what is new.
              cache_control: { type: 'ephemeral' },
              system,
              ...(tools.length > 0
                ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema as Anthropic.Beta.BetaTool.InputSchema })) }
                : {}),
              messages: messages as Anthropic.Beta.BetaMessageParam[],
            });
          } catch (error) {
            throw explain(error);
          }
        },
      });

      const text = response.content
        .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim();
      const calls: ModelToolCall[] = response.content
        .filter((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === 'tool_use')
        .map((block) => ({
          id: block.id,
          name: block.name,
          input: block.input && typeof block.input === 'object' && !Array.isArray(block.input) ? (block.input as Record<string, unknown>) : {},
        }));

      const stop: ModelTurn['stop'] =
        response.stop_reason === 'refusal'
          ? 'refused'
          : response.stop_reason === 'max_tokens'
            ? 'limit'
            : response.stop_reason === 'pause_turn'
              ? 'pause'
              : calls.length > 0
                ? 'tools'
                : 'end';
      return {
        // The whole content goes back next round, thinking blocks included, unchanged.
        message: { role: 'assistant', content: response.content },
        text,
        // A turn cut off by the token limit may hold a half-written tool call. It is not run.
        calls: stop === 'limit' ? [] : calls,
        stop,
        ...(stop === 'refused' && response.stop_details?.explanation ? { refusal: response.stop_details.explanation } : {}),
      };
    },
  };
}

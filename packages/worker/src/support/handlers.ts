import Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Effort } from '@tapestrai/graphql/src/lib/workflow-models';
import { EFFORTS } from '@tapestrai/graphql/src/lib/workflow-models';
import type { JobHandler } from '../worker';
import { claudeModel } from '../workflow/claude';
import { toolEnv } from '../workflow/handlers';
import { engineerHandler } from './engineer';
import { supportTriageHandler } from './triage';

/**
 * The support agent's three jobs.
 *
 *   support.watch     every minute: queue a support.triage run for each request with a new request
 *                     or a client reply the agent has not read
 *   support.triage    one pass over one request, for its client (see triage.ts)
 *   support.engineer  every five minutes: file queued bugs and enhancements as GitHub issues and
 *                     follow their pull requests (see engineer.ts)
 *
 * SUPPORT_AGENT_MODEL and SUPPORT_AGENT_EFFORT choose the model for triage (default
 * WORKFLOW_AGENT_MODEL, then claude-opus-5-5, at medium effort).
 */

function effort(): Effort {
  const value = (process.env.SUPPORT_AGENT_EFFORT || 'medium').toLowerCase() as Effort;
  return EFFORTS.includes(value) ? value : 'medium';
}

export function supportWatchHandler(supabase: SupabaseClient): JobHandler {
  return async () => {
    const { data, error } = await supabase.rpc('job_run_support_watch');
    if (error) throw new Error(error.message);
    return data as Record<string, unknown>;
  };
}

export function supportHandlers(supabase: SupabaseClient): Record<string, JobHandler> {
  let claude: Anthropic | undefined;
  return {
    'support.watch': supportWatchHandler(supabase),
    'support.triage': supportTriageHandler({
      service: supabase,
      env: toolEnv(),
      model: () =>
        claudeModel((claude ??= new Anthropic()), {
          model: process.env.SUPPORT_AGENT_MODEL || process.env.WORKFLOW_AGENT_MODEL || null,
          effort: effort(),
        }),
    }),
    'support.engineer': engineerHandler({
      service: supabase,
      repo: process.env.SUPPORT_GITHUB_REPO || '',
      token: process.env.SUPPORT_GITHUB_TOKEN || '',
    }),
  };
}

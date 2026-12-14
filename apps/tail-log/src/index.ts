import { workerFailure, type TailEvent } from './failures';

interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

/** Keeps each failed request of the web Worker in ops.worker_failures. */
export default {
  async tail(events: TailEvent[], env: Env): Promise<void> {
    const failures = events.map(workerFailure).filter((failure) => failure !== null);
    if (!failures.length) return;
    if (!env.SUPABASE_SERVICE_ROLE_KEY) {
      console.error('[tail-log] SUPABASE_SERVICE_ROLE_KEY is not set; failures were not kept', failures);
      return;
    }
    await Promise.all(
      failures.map(async (failure) => {
        const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/record_worker_failure`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: env.SUPABASE_SERVICE_ROLE_KEY!,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          },
          body: JSON.stringify({ p_event: failure }),
        });
        if (!response.ok) console.error('[tail-log] could not keep a failure', response.status, await response.text(), failure);
      }),
    );
  },
};

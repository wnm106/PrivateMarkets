/**
 * What the job worker container is started with. The Worker's vars and secrets
 * are not visible inside a container, so they are handed over at start.
 */

/** Settings passed to the container when the Worker has them. */
export const PASSED_SETTINGS = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'APP_URL',
  'WORKER_NAME',
  'WORKER_CONCURRENCY',
  'WORKER_LEASE_SECONDS',
  'WORKER_POLL_MS',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'RESEND_API_KEY',
  'NOTIFY_EMAIL_FROM',
  'TAPESTRAI_MCP_ACCESS_TOKEN',
  'WORKFLOW_AGENT_MODEL',
  'WORKFLOW_AGENT_EFFORT',
  'ASSISTANT_BRIEF_MODEL',
  'ASSISTANT_BRIEF_EFFORT',
  'DOCUMENT_REFINE_MODEL',
  // Documents: embedding passages for search by meaning, and the outside reader for scans.
  'VOYAGE_API_KEY',
  'VOYAGE_API_BASE',
  'DOCUMENT_EMBEDDING_MODEL',
  'DOCUMENT_RERANK_MODEL',
  'DOCUMENT_ANSWER_MODEL',
  'LLAMA_CLOUD_API_KEY',
] as const;

/** The worker will not start without these. */
export const REQUIRED_SETTINGS = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] as const;

export type WorkerSettings = Partial<Record<(typeof PASSED_SETTINGS)[number], string>>;

/** The container's environment: every passed setting that is set and not blank. */
export function containerEnv(env: WorkerSettings): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of PASSED_SETTINGS) {
    const value = env[name];
    if (typeof value === 'string' && value.trim() !== '') out[name] = value;
  }
  return out;
}

/** The required settings that are missing, so the cron can say why it did not start the worker. */
export function missingSettings(env: WorkerSettings): string[] {
  const present = containerEnv(env);
  return REQUIRED_SETTINGS.filter((name) => !present[name]);
}

/**
 * A short fingerprint of what the container is started with, never the values.
 * The container keeps the settings it was started with, so when the Worker's
 * settings change (a new var, a rotated key) the running container is stale
 * until it is restarted. The cron compares fingerprints to know when.
 */
export async function settingsFingerprint(settings: Record<string, string>): Promise<string> {
  const text = Object.keys(settings)
    .sort()
    .map((name) => `${name}=${settings[name]}`)
    .join('\n');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].slice(0, 12).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

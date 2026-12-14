/** The parts of a Cloudflare tail event this worker reads. */
export interface TailEvent {
  scriptName?: string | null;
  outcome?: string;
  eventTimestamp?: number | null;
  wallTime?: number;
  cpuTime?: number;
  scriptVersion?: { id?: string } | null;
  event?: {
    request?: { method?: string; url?: string; headers?: Record<string, string> };
    response?: { status?: number };
  } | null;
  exceptions?: Array<{ name?: string; message?: string; timestamp?: number }>;
  logs?: Array<{ level?: string; message?: unknown[]; timestamp?: number }>;
}

/** What one failed request is kept as: the body of record_worker_failure's p_event. */
export interface WorkerFailure {
  occurredAt: string;
  script: string;
  outcome: string;
  method: string | null;
  path: string | null;
  status: number | null;
  wallMs: number | null;
  cpuMs: number | null;
  rayId: string | null;
  versionId: string | null;
  exceptions: Array<{ name: string; message: string }>;
  logs: Array<{ level: string; message: string }>;
}

const MAX_LOGS = 20;
const MAX_TEXT = 2000;

const clip = (text: string) => (text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT)}…`);

function logText(parts: unknown[] | undefined): string {
  return clip((parts ?? []).map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' '));
}

/** A request failed when it did not finish cleanly, threw, or answered with a server error. */
export function failed(event: TailEvent): boolean {
  if (event.outcome && event.outcome !== 'ok') return true;
  if ((event.exceptions?.length ?? 0) > 0) return true;
  return (event.event?.response?.status ?? 0) >= 500;
}

/**
 * The failure to keep, or null for a request that finished cleanly. Only the path is kept,
 * never the query string, and only warnings and errors from the request's logs.
 */
export function workerFailure(event: TailEvent): WorkerFailure | null {
  if (!failed(event)) return null;
  const request = event.event?.request;
  let path: string | null = null;
  if (request?.url) {
    try {
      path = new URL(request.url).pathname;
    } catch {
      path = null;
    }
  }
  const finite = (n: number | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null);
  return {
    occurredAt: new Date(event.eventTimestamp ?? Date.now()).toISOString(),
    script: event.scriptName || 'unknown',
    outcome: event.outcome || 'unknown',
    method: request?.method ?? null,
    path,
    status: event.event?.response?.status ?? null,
    wallMs: finite(event.wallTime),
    cpuMs: finite(event.cpuTime),
    rayId: request?.headers?.['cf-ray'] ?? null,
    versionId: event.scriptVersion?.id ?? null,
    exceptions: (event.exceptions ?? []).map((e) => ({ name: e.name ?? 'Error', message: clip(e.message ?? '') })),
    logs: (event.logs ?? [])
      .filter((log) => log.level === 'error' || log.level === 'warn')
      .slice(-MAX_LOGS)
      .map((log) => ({ level: log.level ?? 'log', message: logText(log.message) })),
  };
}

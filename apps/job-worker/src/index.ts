import { Container, getContainer } from '@cloudflare/containers';
import { containerEnv, missingSettings, settingsFingerprint, type WorkerSettings } from './env';

interface Env extends WorkerSettings {
  JOB_WORKER: DurableObjectNamespace<JobWorker>;
}

/** The one instance. The worker claims runs itself, so one is enough; more could be added by name. */
const INSTANCE = 'main';

/**
 * The job worker (packages/worker) in a container. It makes no requests and
 * serves none, so nothing would count as activity: the container is kept
 * running instead of being put to sleep when the activity timer runs out.
 */
export class JobWorker extends Container<Env> {
  sleepAfter = '10m';

  override async onActivityExpired(): Promise<void> {
    // Not stopping here renews the timer. The worker stops only on a deploy or a crash,
    // and the cron below starts it again within a minute.
  }

  override onStart(): void {
    console.log(JSON.stringify({ message: 'Job worker container started' }));
  }

  override onStop(params: { exitCode?: number; reason?: string }): void {
    console.log(JSON.stringify({ message: 'Job worker container stopped', ...params }));
  }

  override onError(error: unknown): void {
    console.error(JSON.stringify({ message: 'Job worker container failed', error: String(error) }));
  }

  /**
   * Starts the container when it is not running. When the settings it should have
   * differ from the ones it was started with, stops it first: a running container
   * keeps its old settings, so a deploy that adds one would otherwise never reach it.
   * The next cron tick starts it again with the new ones.
   */
  async ensureRunning(envVars: Record<string, string>): Promise<{ state: string; restarted?: boolean }> {
    const wanted = await settingsFingerprint(envVars);
    const had = await this.ctx.storage.get<string>('settings');
    if (had !== wanted) {
      await this.ctx.storage.put('settings', wanted);
      const before = await this.getState();
      if (before.status === 'running' || before.status === 'healthy') {
        console.log(JSON.stringify({ message: 'Job worker settings changed: restarting the container' }));
        await this.stop();
        return { state: 'restarting', restarted: true };
      }
    }
    await this.start({ envVars });
    const state = await this.getState();
    return { state: state.status };
  }
}

export default {
  /** Every minute: make sure the worker is up. */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const missing = missingSettings(env);
    if (missing.length) {
      console.error(JSON.stringify({ message: 'Job worker not started: settings missing', missing }));
      return;
    }
    const stub = getContainer(env.JOB_WORKER, INSTANCE);
    const result = await stub.ensureRunning(containerEnv(env));
    console.log(JSON.stringify({ message: 'Job worker checked', ...result }));
  },

  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

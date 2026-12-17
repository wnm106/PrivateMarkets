import { createHash, randomInt } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyEnv, type Fetch, type NotifyEnv } from './notify';
import { JobError, type JobHandler } from './worker';

/**
 * workflow.portal_code: emails a sign-in code to the person a workflow form
 * was sent to (supabase/migrations/20270450100000_portal_sign_in.sql).
 *
 * The code is made here and only its SHA-256 is handed to the database, so it
 * is kept nowhere in plain text: not in the job's payload, not in the form.
 * The database stores the hash only for a form that asked for a code and has
 * none yet, and says where to send it. When the email cannot be sent the code
 * is simply not delivered, and the person asks for another after a minute;
 * trying the same run again would find the code already stored and send
 * nothing, so a failed send is not retried.
 */

export function signInCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function codeHash(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export function codeEmail(code: string, title: string, from: string | null): { subject: string; text: string } {
  return {
    subject: `Your code for "${title}"`,
    text: [
      'Hello,',
      '',
      `Your sign-in code for "${title}"${from ? ` from ${from}` : ''} is:`,
      '',
      `    ${code.slice(0, 3)} ${code.slice(3)}`,
      '',
      'Type it on the form. It works once, for 10 minutes.',
      '',
      'If you did not ask for this code, you can ignore this email. Nobody can open the form without it.',
    ].join('\n'),
  };
}

interface Target {
  clientId: string;
  email: string;
  title: string;
  from: string | null;
}

export function portalCodeHandler(supabase: SupabaseClient, env: NotifyEnv = notifyEnv(), fetcher: Fetch = fetch as unknown as Fetch): JobHandler {
  return async (run) => {
    const formId = typeof run.payload.formId === 'string' ? run.payload.formId : '';
    if (!/^[0-9a-f-]{36}$/i.test(formId)) throw new JobError('The job has no formId.');
    if (!env.resendApiKey || !env.emailFrom) {
      throw new JobError('The worker has no RESEND_API_KEY and NOTIFY_EMAIL_FROM, so it cannot email a sign-in code.');
    }
    const code = signInCode();
    const { data, error } = await supabase.rpc('workflow_worker_portal_code', { p_form_id: formId, p_code_hash: codeHash(code) });
    if (error) throw new Error(error.message);
    const target = (data || null) as Target | null;
    if (!target) return { sent: 0, note: 'Nothing to send: the form was answered, or its code was already sent.' };
    // One answer whether the form is another client's or missing: it must not say which.
    if (target.clientId !== run.clientId) throw new JobError('This client has no form waiting for a code with that id.');

    const message = codeEmail(code, target.title, target.from);
    const response = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.resendApiKey}`, 'Idempotency-Key': `portal-code-${run.id}` },
      body: JSON.stringify({ from: env.emailFrom, to: [target.email], subject: message.subject, text: message.text }),
    });
    // The run's error is shown on the Jobs page, so it names the status only, never the address.
    if (!response.ok) throw new JobError(`The sign-in code was not emailed: HTTP ${response.status}. The person can ask for another in a minute.`);
    return { sent: 1 };
  };
}

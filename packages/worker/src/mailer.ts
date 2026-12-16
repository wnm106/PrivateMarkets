import nodemailer from 'nodemailer';

/**
 * The one place the worker sends email from. Two ways, chosen by what the worker is set up with:
 *
 *   SMTP    SMTP_USER and SMTP_PASSWORD (SMTP_HOST defaults to smtp.gmail.com, SMTP_PORT to 465).
 *           For a domain on Google Workspace: the mailbox and an app password for it.
 *   Resend  RESEND_API_KEY and NOTIFY_EMAIL_FROM.
 *
 * SMTP wins when both are set. NOTIFY_EMAIL_FROM is the From line; with SMTP it defaults to the mailbox.
 */

export interface MailEnv {
  resendApiKey?: string;
  emailFrom?: string;
  smtp?: { host: string; port: number; user: string; password: string };
}

export interface Mail {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  /** Resend keeps the key for 24 hours and does not send a second email with it. */
  idempotencyKey?: string;
}

export type MailFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** SMTP settings from the environment, when both the mailbox and its password are set. */
export function smtpFromEnv(source: NodeJS.ProcessEnv = process.env): MailEnv['smtp'] | undefined {
  const user = source.SMTP_USER?.trim();
  const password = source.SMTP_PASSWORD;
  if (!user || !password) return undefined;
  const port = Number(source.SMTP_PORT) || 465;
  return { host: source.SMTP_HOST?.trim() || 'smtp.gmail.com', port, user, password };
}

export function fromAddress(env: MailEnv): string | undefined {
  return env.emailFrom || env.smtp?.user;
}

/** True when the worker can send email at all. */
export function mailConfigured(env: MailEnv): boolean {
  return Boolean(fromAddress(env) && (env.smtp || env.resendApiKey));
}

export const MAIL_NOT_CONFIGURED = 'The worker has no email settings: set SMTP_USER and SMTP_PASSWORD, or RESEND_API_KEY and NOTIFY_EMAIL_FROM.';

export type Transport = { sendMail(message: Record<string, unknown>): Promise<unknown> };

function smtpTransport(smtp: NonNullable<MailEnv['smtp']>): Transport {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  }) as unknown as Transport;
}

/**
 * Sends one email. Returns null when it went, or a short reason when it did not. The reason names
 * the status or the SMTP code, never the address or the provider's whole reply.
 */
export async function sendMail(env: MailEnv, fetcher: MailFetch, mail: Mail, transport?: Transport): Promise<string | null> {
  const from = fromAddress(env);
  if (!from || !(env.smtp || env.resendApiKey)) return MAIL_NOT_CONFIGURED;
  try {
    if (env.smtp) {
      await (transport || smtpTransport(env.smtp)).sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text, ...(mail.html ? { html: mail.html } : {}) });
      return null;
    }
    const response = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.resendApiKey}`, ...(mail.idempotencyKey ? { 'Idempotency-Key': mail.idempotencyKey } : {}) },
      body: JSON.stringify({ from, to: mail.to, subject: mail.subject, text: mail.text, ...(mail.html ? { html: mail.html } : {}) }),
    });
    if (response.ok) return null;
    const text = await response.text().catch(() => '');
    return `HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`;
  } catch (error) {
    const code = (error as { responseCode?: number; code?: string })?.responseCode;
    const name = (error as { code?: string })?.code;
    if (env.smtp) return `SMTP ${code || name || 'could not be reached'}`;
    return error instanceof Error ? error.message : String(error);
  }
}

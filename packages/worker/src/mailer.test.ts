import { describe, expect, it } from 'vitest';
import { fromAddress, mailConfigured, sendMail, smtpFromEnv, type MailFetch } from './mailer';

const ok: MailFetch = async () => ({ ok: true, status: 200, text: async () => '' });

describe('smtpFromEnv', () => {
  it('needs the mailbox and its password, and defaults to Gmail on 465', () => {
    expect(smtpFromEnv({ SMTP_USER: 'support@example.test' } as never)).toBeUndefined();
    expect(smtpFromEnv({ SMTP_USER: ' support@example.test ', SMTP_PASSWORD: 'pw' } as never)).toEqual({ host: 'smtp.gmail.com', port: 465, user: 'support@example.test', password: 'pw' });
    expect(smtpFromEnv({ SMTP_USER: 'a@b.test', SMTP_PASSWORD: 'pw', SMTP_HOST: 'smtp-relay.gmail.com', SMTP_PORT: '587' } as never)).toMatchObject({ host: 'smtp-relay.gmail.com', port: 587 });
  });
});

describe('sendMail', () => {
  const smtp = { host: 'h', port: 465, user: 'support@example.test', password: 'pw' };

  it('sends through SMTP from the mailbox when no From is set, with the HTML part', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const result = await sendMail({ smtp }, ok, { to: ['a@example.test'], subject: 's', text: 't', html: '<p>t</p>' }, { sendMail: async (m) => void sent.push(m) });
    expect(result).toBeNull();
    expect(sent[0]).toMatchObject({ from: 'support@example.test', to: ['a@example.test'], subject: 's', html: '<p>t</p>' });
    expect(fromAddress({ smtp, emailFrom: 'Support <support@example.test>' })).toBe('Support <support@example.test>');
  });

  it('names the SMTP code and nothing about the address when a send fails', async () => {
    const result = await sendMail({ smtp }, ok, { to: ['a@example.test'], subject: 's', text: 't' }, { sendMail: async () => { throw Object.assign(new Error('535 bad login for a@example.test'), { responseCode: 535 }); } });
    expect(result).toBe('SMTP 535');
  });

  it('uses Resend when there is no SMTP, and says so when there is neither', async () => {
    const calls: string[] = [];
    const fetcher: MailFetch = async (url, init) => (calls.push(`${url} ${JSON.parse(init.body).from}`), { ok: true, status: 200, text: async () => '' });
    expect(await sendMail({ resendApiKey: 'k', emailFrom: 'f@example.test' }, fetcher, { to: ['a@example.test'], subject: 's', text: 't' })).toBeNull();
    expect(calls).toEqual(['https://api.resend.com/emails f@example.test']);
    expect(mailConfigured({})).toBe(false);
    expect(await sendMail({}, ok, { to: ['a@example.test'], subject: 's', text: 't' })).toMatch(/SMTP_USER/);
  });
});

'use client';

import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { FormFields } from '@/components/workflows/FormFields';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { asFields, uploadFormFile, type FormField, type UploadedFile } from '@/lib/workflow-forms';
import type { MutationErrors } from '@/lib/workflows';

/**
 * A form sent to someone outside the firm, opened by its private link. No
 * account: the link is the key. It shows only the form, works once, and
 * expires. A form that requires sign-in shows only its title and sender until
 * the person types a code emailed to the address it was sent to; the session
 * that gives is kept for this tab only. See docs/WORKFLOWS.md.
 */

interface PortalForm {
  title: string;
  from: string | null;
  dueAt: string | null;
  signInRequired?: boolean;
  signedIn?: boolean;
  codeTo?: string | null;
  codeSent?: boolean;
  instructions?: string | null;
  fields?: unknown;
  files?: UploadedFile[];
}

const QUERY = `query WorkflowPortalForm($token: String!, $session: String) { workflowPortalForm(token: $token, session: $session) }`;
const SUBMIT = `mutation SubmitWorkflowPortalForm($token: String!, $outcome: String!, $answers: JSON, $note: String, $session: String) {
  submitWorkflowPortalForm(token: $token, outcome: $outcome, answers: $answers, note: $note, session: $session) { success errors { message } }
}`;
const REQUEST_CODE = `mutation RequestWorkflowPortalCode($token: String!) { requestWorkflowPortalCode(token: $token) { codeTo errors { message } } }`;
const VERIFY_CODE = `mutation VerifyWorkflowPortalCode($token: String!, $code: String!) {
  verifyWorkflowPortalCode(token: $token, code: $code) { signedIn session problem errors { message } }
}`;

const sessionKey = (token: string) => `portal-session:${token.slice(0, 12)}`;

function readSession(token: string): string | null {
  try {
    return window.sessionStorage.getItem(sessionKey(token));
  } catch {
    return null;
  }
}

function keepSession(token: string, session: string | null) {
  try {
    if (session) window.sessionStorage.setItem(sessionKey(token), session);
    else window.sessionStorage.removeItem(sessionKey(token));
  } catch {
    // A browser that keeps nothing signs in again on reload.
  }
}

const muted = { color: 'var(--ink-3)', fontSize: 14, lineHeight: 1.5 } as const;

function SignIn({ token, form, onSignedIn }: { token: string; form: PortalForm; onSignedIn(session: string): void }) {
  const [asked, setAsked] = useState(form.codeSent === true);
  const [codeTo, setCodeTo] = useState(form.codeTo || null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const ask = async () => {
    setBusy(true);
    setMessage('');
    const { data, error } = await graphqlMutation<{ requestWorkflowPortalCode: { codeTo: string | null; errors: MutationErrors } }>(REQUEST_CODE, { token });
    setBusy(false);
    const problem = error?.message || data?.requestWorkflowPortalCode.errors[0]?.message;
    if (problem) {
      setMessage(problem);
      return;
    }
    setCodeTo(data?.requestWorkflowPortalCode.codeTo || codeTo);
    setAsked(true);
  };

  const verify = async () => {
    setBusy(true);
    setMessage('');
    const { data, error } = await graphqlMutation<{ verifyWorkflowPortalCode: { signedIn: boolean; session: string | null; problem: string | null; errors: MutationErrors } }>(VERIFY_CODE, { token, code });
    setBusy(false);
    const result = data?.verifyWorkflowPortalCode;
    const problem = error?.message || result?.errors[0]?.message || result?.problem;
    if (result?.signedIn && result.session) {
      onSignedIn(result.session);
      return;
    }
    setMessage(problem || 'That code was not taken.');
  };

  return (
    <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
      <p style={muted}>
        This form asks for personal documents, so it opens only for the person it was sent to. We will email a six-digit code to {codeTo || 'the address it was sent to'}.
      </p>
      {asked && (
        <form
          style={{ display: 'grid', gap: 8 }}
          onSubmit={(event) => {
            event.preventDefault();
            void verify();
          }}
        >
          <label htmlFor="portal-code" style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-2)' }}>Code from the email</label>
          <input
            id="portal-code"
            className="text-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            style={{ width: 160, fontSize: 18, letterSpacing: 2 }}
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/[^0-9 ]/g, '').slice(0, 7))}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" disabled={busy || code.replace(/\s/g, '').length !== 6}>Open the form</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void ask()}>Send a new code</button>
          </div>
          <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>The code works once, for 10 minutes. It can take a minute to arrive.</span>
        </form>
      )}
      {!asked && (
        <div>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void ask()}>Email me a code</button>
        </div>
      )}
      {message && <div role="alert" style={{ fontSize: 13, color: 'var(--red)' }}>{message}</div>}
    </div>
  );
}

export default function PortalFormPage() {
  const params = useParams<{ token: string }>();
  const token = String(params?.token || '');
  const [form, setForm] = useState<PortalForm | null>(null);
  const [fields, setFields] = useState<FormField[]>([]);
  const [session, setSession] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'missing' | 'open' | 'done' | 'declined'>('loading');

  const load = useCallback(async (withSession: string | null) => {
    const result = await graphqlQuery<{ workflowPortalForm: PortalForm | null }>(QUERY, { token, session: withSession }, 'network-only');
    if (result.aborted) return;
    const found = result.data?.workflowPortalForm || null;
    // A session that no longer opens the form (it ran out) is dropped, and the person signs in again.
    if (found?.signInRequired && !found.signedIn && withSession) {
      keepSession(token, null);
      setSession(null);
    }
    setForm(found);
    setFields(asFields(found?.fields));
    setState(found ? 'open' : 'missing');
  }, [token]);

  useEffect(() => {
    const kept = readSession(token);
    setSession(kept);
    void load(kept);
  }, [token, load]);

  const signedIn = form ? !form.signInRequired || form.signedIn === true : false;

  return (
    <main style={{ minHeight: '100vh', background: 'var(--bg-alt, #f6f7f9)', padding: '48px 16px', boxSizing: 'border-box' }}>
      <div style={{ maxWidth: 560, margin: '0 auto', background: 'var(--surface, #fff)', border: '1px solid var(--line, #e5e7eb)', borderRadius: 10, padding: 24 }}>
        {state === 'loading' && <p style={{ color: 'var(--ink-3)' }}>Opening the form…</p>}
        {state === 'missing' && (
          <>
            <h1 style={{ fontSize: 18, margin: '0 0 8px' }}>This link does not work</h1>
            <p style={muted}>It may have been used already, or it has expired. Ask the person who sent it for a new one.</p>
          </>
        )}
        {(state === 'done' || state === 'declined') && (
          <>
            <h1 style={{ fontSize: 18, margin: '0 0 8px' }}>{state === 'done' ? 'Thank you' : 'Declined'}</h1>
            <p style={muted}>
              {state === 'done' ? 'Your answers were sent.' : 'The firm has been told you declined.'} You can close this page. The link no longer works.
            </p>
          </>
        )}
        {state === 'open' && form && (
          <>
            {form.from && <div style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 4 }}>From {form.from}</div>}
            <h1 style={{ fontSize: 20, margin: '0 0 8px' }}>{form.title}</h1>
            {form.dueAt && <p style={{ fontSize: 12, color: 'var(--ink-3)' }}>Please answer by {form.dueAt.slice(0, 16).replace('T', ' ')} UTC.</p>}
            {!signedIn && (
              <SignIn
                token={token}
                form={form}
                onSignedIn={(next) => {
                  keepSession(token, next);
                  setSession(next);
                  void load(next);
                }}
              />
            )}
            {signedIn && (
              <>
                {form.instructions && <p style={{ fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{form.instructions}</p>}
                <div style={{ marginTop: 16 }}>
                  <FormFields
                    fields={fields}
                    files={form.files || []}
                    upload={(field, file) => uploadFormFile({ token, session }, field, file)}
                    onSubmit={async (outcome, answers, note) => {
                      const { data, error } = await graphqlMutation<{ submitWorkflowPortalForm: { success: boolean; errors: MutationErrors } }>(SUBMIT, { token, outcome, answers, note, session });
                      const problem = error?.message || data?.submitWorkflowPortalForm.errors[0]?.message;
                      if (problem || !data?.submitWorkflowPortalForm.success) return problem || 'The answers could not be sent.';
                      keepSession(token, null);
                      setState(outcome === 'SUBMITTED' ? 'done' : 'declined');
                      return null;
                    }}
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}

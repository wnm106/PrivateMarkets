'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { knowledgeArgument } from '@/lib/dq-scores';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { announceSupportChange, createSupportRequest, uploadSupportFiles } from '@/lib/support';
import { SUPPORT_KIND_LABELS, SUPPORT_PRIORITY_LABELS } from '@tapestrai/graphql/src/lib/support-tabs';

/**
 * Ask for help from any page. The request keeps the page, the open tab and the
 * As Of and Knowledge dates the person had, so support sees what they saw.
 */

const MY_CLIENTS_QUERY = `query SupportClients { me { clients { id clientName isActive } impersonating { clientId clientName } } }`;

interface ClientChoice {
  id: string;
  name: string;
}

export function GetHelpButton() {
  const pathname = usePathname() || '/';
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="tasks-launcher is-icon"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label="Get help"
        title="Get help"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
          <path d="M12 8v4M12 15.5h.01" />
        </svg>
      </button>
      {open && <GetHelpDialog pathname={pathname} onClose={() => setOpen(false)} />}
    </>
  );
}

export function GetHelpDialog({ pathname, onClose, onFiled }: { pathname: string; onClose: () => void; onFiled?: (id: string) => void }) {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  // Null means now: the store holds today's date when the Known box is blank.
  const knowledgeDate = knowledgeArgument(useTemporalStore((state) => state.knowledgeDate) || '');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [kind, setKind] = useState('QUESTION');
  const [priority, setPriority] = useState('NORMAL');
  const [files, setFiles] = useState<File[]>([]);
  const [clients, setClients] = useState<ClientChoice[] | null>(null);
  const [clientId, setClientId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filed, setFiled] = useState<{ id: string; ref: string | null; fileProblems: string[] } | null>(null);
  const titleBox = useRef<HTMLInputElement>(null);
  const tab = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('tab');

  useEffect(() => {
    titleBox.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    void graphqlQuery<{ me: { clients: Array<{ id: string; clientName: string; isActive: boolean | null }>; impersonating: { clientId: string; clientName: string | null } | null } | null }>(
      MY_CLIENTS_QUERY,
    ).then((result) => {
      const me = result.data?.me;
      if (!me) return setClients([]);
      // In support mode the request belongs to the client being supported.
      const list = me.impersonating
        ? [{ id: me.impersonating.clientId, name: me.impersonating.clientName || 'This client' }]
        : me.clients.filter((client) => client.isActive !== false).map((client) => ({ id: client.id, name: client.clientName }));
      setClients(list);
      if (list.length === 1) setClientId(list[0].id);
    });
  }, []);

  const needsClient = (clients?.length ?? 0) > 1;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim()) return setError('Give the request a short title.');
    if (needsClient && !clientId) return setError('Choose the client this is about.');
    setSaving(true);
    setError('');
    const created = await createSupportRequest({
      title: title.trim(),
      body: body.trim(),
      kind,
      priority,
      clientId: clientId || null,
      pagePath: pathname,
      pageTab: tab,
      asOfDate: asOfDate || null,
      knowledgeDate: knowledgeDate || null,
    });
    if (!created.id) {
      setSaving(false);
      return setError(created.error || 'The request could not be sent.');
    }
    const owner = clientId || clients?.[0]?.id || '';
    const fileProblems = files.length && owner ? await uploadSupportFiles({ id: created.id, clientId: owner }, files) : [];
    setSaving(false);
    setFiled({ id: created.id, ref: created.ref, fileProblems });
    announceSupportChange();
    onFiled?.(created.id);
  }

  return (
    <div className="rd-backdrop" role="presentation" onClick={onClose}>
      <div className="sup-dialog" role="dialog" aria-modal="true" aria-label="Get help" onClick={(event) => event.stopPropagation()}>
        <div className="sup-dialog-head">
          <h2>Get help</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        {filed ? (
          <div className="sup-dialog-body">
            <p>
              Your request {filed.ref || ''} is with support. Replies show on the <Link href={`/support?request=${filed.id}`} onClick={onClose}>Support</Link> page,
              and the Support item in the sidebar counts unread replies.
            </p>
            {filed.fileProblems.length > 0 && (
              <p role="alert" className="sup-error">These files were not attached: {filed.fileProblems.join('; ')}. Add them on the request.</p>
            )}
          </div>
        ) : (
          <form className="sup-dialog-body" onSubmit={(event) => void submit(event)}>
            <p className="sup-note">
              Support will see the page you are on ({pathname}{tab ? `, ${tab} tab` : ''}) and your dates (As Of {asOfDate || 'today'}
              {knowledgeDate ? `, known at ${knowledgeDate}` : ''}).
            </p>
            {needsClient && (
              <label className="sup-field">
                <span>Client</span>
                <select className="text-input" value={clientId} onChange={(event) => setClientId(event.target.value)}>
                  <option value="">Choose a client</option>
                  {clients!.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
                </select>
              </label>
            )}
            <label className="sup-field">
              <span>What is it about?</span>
              <select className="text-input" value={kind} onChange={(event) => setKind(event.target.value)}>
                {Object.entries(SUPPORT_KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="sup-field">
              <span>Title</span>
              <input ref={titleBox} className="text-input" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="In a few words" />
            </label>
            <label className="sup-field">
              <span>Describe it</span>
              <textarea
                className="text-input sup-textarea"
                rows={6}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder="What you were doing, what you expected and what happened. Name the fund or record and the figure."
              />
            </label>
            <label className="sup-field">
              <span>How urgent?</span>
              <select className="text-input" value={priority} onChange={(event) => setPriority(event.target.value)}>
                {Object.entries(SUPPORT_PRIORITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="sup-field">
              <span>Screenshots or files</span>
              <input type="file" multiple onChange={(event) => setFiles(Array.from(event.target.files || []))} />
            </label>
            {error && <p role="alert" className="sup-error">{error}</p>}
            <div className="sup-actions">
              <button type="button" className="btn" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving || clients === null}>{saving ? 'Sending…' : 'Send request'}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import {
  addSupportMessage,
  announceSupportChange,
  SUPPORT_CHANGED_EVENT,
  formatSize,
  formatWhen,
  groupByClient,
  groupByStatus,
  loadSupportList,
  loadSupportRequest,
  markSupportRead,
  setSupportAgentMode,
  supportFileLink,
  updateSupportRequest,
  uploadSupportFiles,
  type SupportRequest,
  type SupportSummary,
} from '@/lib/support';
import { usePublishTabs, usePublishViewContext } from '@/lib/view-context';
import { sanitizeSupportHtml } from '@tapestrai/graphql/src/lib/support-html';
import {
  AUTHOR_LABELS,
  statusLabel,
  READ_HOW_LABELS,
  TRIAGE_OUTCOME_LABELS,
  supportTabs,
  SUPPORT_KIND_LABELS,
  SUPPORT_PRIORITY_LABELS,
  SUPPORT_STATUS_LABELS,
  SUPPORT_TAB_INFO,
  type SupportTabKey,
} from '@tapestrai/graphql/src/lib/support-tabs';
import { GetHelpDialog } from './GetHelpDialog';

/**
 * The Support page: a tree of requests beside the chosen one's Conversation
 * and Details tabs. People in a client see their own requests (and every one
 * in their client with support.manage), grouped by where they stand. Platform
 * staff see every client's, one client per tree branch. The chosen request and
 * tab are in the URL (?request=&tab=).
 */

const ME_QUERY = `query SupportMe { me { isTenantAdmin } }`;
const TAB_KEYS = Object.keys(SUPPORT_TAB_INFO) as SupportTabKey[];

export function SupportWorkspace() {
  const pathname = usePathname() || '/support';
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<SupportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [staffView, setStaffView] = useState(false);
  const [search, setSearch] = useState('');
  const [asking, setAsking] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get('request'));
  const askedTab = searchParams.get('tab');
  const [tab, setTabState] = useState<SupportTabKey>(askedTab && (TAB_KEYS as string[]).includes(askedTab) ? (askedTab as SupportTabKey) : 'conversation');
  const [request, setRequest] = useState<SupportRequest | null>(null);
  const [requestError, setRequestError] = useState('');
  const [openBranches, setOpenBranches] = useState<Record<string, boolean>>({});

  const writeUrl = useCallback(
    (next: { request?: string | null; tab?: SupportTabKey }) => {
      const params = new URLSearchParams(window.location.search);
      if (next.request !== undefined) {
        if (next.request) params.set('request', next.request);
        else params.delete('request');
      }
      if (next.tab !== undefined) {
        if (next.tab === 'conversation') params.delete('tab');
        else params.set('tab', next.tab);
      }
      const text = params.toString();
      window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
    },
    [pathname],
  );

  const choose = (id: string) => {
    setSelectedId(id);
    writeUrl({ request: id });
  };
  const setTab = (next: SupportTabKey) => {
    setTabState(next);
    writeUrl({ tab: next });
  };

  const loadList = useCallback(async () => {
    const result = await loadSupportList();
    setRows(result.rows);
    setListError(result.error || '');
    setLoading(false);
  }, []);

  const loadOne = useCallback(async (id: string) => {
    const result = await loadSupportRequest(id);
    setRequest(result.request);
    setRequestError(result.error || '');
    if (result.request?.unread) {
      await markSupportRead(id);
      announceSupportChange();
      setRows((all) => all.map((row) => (row.id === id ? { ...row, unread: false } : row)));
    }
  }, []);

  useEffect(() => {
    void loadList();
    void graphqlQuery<{ me: { isTenantAdmin: boolean } | null }>(ME_QUERY).then((result) => {
      const me = result.data?.me;
      setStaffView(Boolean(me?.isTenantAdmin));
    });
  }, [loadList]);

  // A request filed from the Guide panel, or changed elsewhere, shows here at once.
  useEffect(() => {
    const reload = () => void loadList();
    window.addEventListener(SUPPORT_CHANGED_EVENT, reload);
    return () => window.removeEventListener(SUPPORT_CHANGED_EVENT, reload);
  }, [loadList]);

  useEffect(() => {
    setRequest(null);
    setRequestError('');
    if (selectedId) void loadOne(selectedId);
  }, [selectedId, loadOne]);

  const refresh = async () => {
    await Promise.all([loadList(), selectedId ? loadOne(selectedId) : Promise.resolve()]);
    announceSupportChange();
  };

  const text = search.trim().toLowerCase();
  const shown = useMemo(
    () => (text ? rows.filter((row) => `${row.ref} ${row.title} ${row.clientName} ${row.requestedBy || ''}`.toLowerCase().includes(text)) : rows),
    [rows, text],
  );
  const branches = useMemo(
    () =>
      staffView
        ? groupByClient(shown).map((group) => ({ key: group.clientId, label: group.clientName, rows: group.rows, note: `${group.open} open` }))
        : groupByStatus(shown).map((group) => ({ key: group.key, label: group.label, rows: group.rows, note: '' })),
    [shown, staffView],
  );

  const selectedSummary = rows.find((row) => row.id === selectedId) || null;
  const openCount = rows.filter((row) => !['RESOLVED', 'CLOSED'].includes(row.status)).length;
  const unreadCount = rows.filter((row) => row.unread).length;

  usePublishViewContext({
    activity: 'viewing',
    kind: 'support',
    label: 'Support',
    summary: loading
      ? 'Support requests'
      : `${rows.length} support ${rows.length === 1 ? 'request' : 'requests'}, ${openCount} open, ${unreadCount} with unread replies${staffView ? ', across every client' : ''}`,
    snapshot: loading
      ? undefined
      : {
          view: staffView ? 'platform staff, every client' : 'requests you can see in your client',
          chosen: selectedSummary ? `${selectedSummary.ref}: ${selectedSummary.title}` : null,
          requests: rows.slice(0, 60).map((row) => ({
            ref: row.ref,
            title: row.title,
            client: staffView ? row.clientName : undefined,
            status: statusLabel(row.status),
            priority: row.priority,
            filedBy: row.requestedBy,
            unread: row.unread || undefined,
          })),
        },
  });
  usePublishTabs(selectedId ? supportTabs(request) : {});

  return (
    <div className="view-fade">
      <div className="crumbs">
        <Link href="/" className="crumb-link">Home</Link>
        <span className="sep">›</span>
        <span className="crumb-current">Support</span>
        {selectedSummary && (
          <>
            <span className="sep">›</span>
            <span className="crumb-current">{selectedSummary.ref}</span>
          </>
        )}
      </div>
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }}></div>
          <div>
            <div className="page-title">Support</div>
            <div className="page-meta">
              {staffView
                ? 'Every client’s requests for help. Choose a client, then a request, to read it and reply.'
                : 'Your requests for help and the replies to them. Ask from any page: open the Guide (the ? in the top bar) and choose Ask support for help, or use Ask for help here.'}
            </div>
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setAsking(true)}>Ask for help</button>
      </div>

      <div className="resp-toolbar">
        <label className="resp-field resp-search">
          <span className="resp-label">Find</span>
          <input className="text-input" type="search" placeholder="A request number, title, client or person" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>

      {listError && <div role="alert" className="resp-note resp-error">{listError}</div>}

      <div className="resp-split">
        <div className="resp-pane">
          {loading ? (
            <div className="resp-tree-note resp-pane-note">Loading requests…</div>
          ) : rows.length === 0 ? (
            <div className="resp-tree-note resp-pane-note">No requests yet.</div>
          ) : (
            <ul className="resp-tree" role="tree" aria-label={staffView ? 'Clients and their requests' : 'Requests by status'}>
              {branches.map((branch) => {
                const open = openBranches[branch.key] ?? (text.length > 0 || branch.rows.some((row) => row.id === selectedId) || (!staffView && branch.key !== 'done'));
                const unread = branch.rows.filter((row) => row.unread).length;
                return (
                  <li key={branch.key} role="treeitem" aria-expanded={open} aria-selected={false}>
                    <div className="resp-node resp-node-type">
                      <button type="button" className="resp-caret" onClick={() => setOpenBranches((all) => ({ ...all, [branch.key]: !open }))} aria-label={`${open ? 'Close' : 'Open'} ${branch.label}`}>
                        <span aria-hidden>{open ? '▾' : '▸'}</span>
                      </button>
                      <button type="button" className="resp-pick" onClick={() => setOpenBranches((all) => ({ ...all, [branch.key]: !open }))}>
                        <span className="resp-node-name">{branch.label}</span>
                        <span className="resp-scope">{branch.rows.length.toLocaleString()}</span>
                        {branch.note && <span className="resp-scope">{branch.note}</span>}
                        {unread > 0 && <span className="resp-tag resp-tag-mine">{unread} unread</span>}
                      </button>
                    </div>
                    {open && (
                      <ul role="group">
                        {branch.rows.length === 0 && <li className="resp-tree-note" style={{ paddingLeft: 32 }}>None.</li>}
                        {branch.rows.map((row) => {
                          const active = row.id === selectedId;
                          return (
                            <li key={row.id} role="treeitem" aria-selected={active}>
                              <div className={`resp-node${active ? ' is-selected' : ''}`} style={{ paddingLeft: 32 }}>
                                <button type="button" className="resp-pick sup-pick" aria-current={active ? 'true' : undefined} onClick={() => choose(row.id)}>
                                  <span className={`resp-node-name${row.unread ? ' sup-unread' : ''}`}>{row.ref} · {row.title}</span>
                                  <span className="resp-scope">{staffView ? statusLabel(row.status) : formatWhen(row.lastMessageAt)}</span>
                                  {['HIGH', 'URGENT'].includes(row.priority) && <span className="resp-tag">{SUPPORT_PRIORITY_LABELS[row.priority]}</span>}
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
              {shown.length === 0 && <li className="resp-tree-note">No request matches.</li>}
            </ul>
          )}
        </div>

        <div className="resp-pane resp-detail" aria-live="polite">
          {!selectedId ? (
            <>
              <h2 className="resp-detail-title">{staffView ? 'Every client' : 'Your requests'}</h2>
              <div className="resp-note">
                {loading
                  ? 'Loading…'
                  : `${rows.length} ${rows.length === 1 ? 'request' : 'requests'}: ${openCount} open, ${unreadCount} with an unread reply. Choose one in the tree to read it and reply.`}
              </div>
            </>
          ) : requestError ? (
            <div role="alert" className="resp-note resp-error">{requestError}</div>
          ) : !request ? (
            <div className="resp-note">Loading the request…</div>
          ) : (
            <RequestPanel request={request} tab={tab} onTab={setTab} onChanged={refresh} />
          )}
        </div>
      </div>

      {asking && (
        <GetHelpDialog
          pathname="/support"
          onClose={() => setAsking(false)}
          onFiled={(id) => {
            void loadList();
            choose(id);
          }}
        />
      )}
    </div>
  );
}

function RequestPanel({ request, tab, onTab, onChanged }: { request: SupportRequest; tab: SupportTabKey; onTab: (tab: SupportTabKey) => void; onChanged: () => Promise<void> }) {
  return (
    <>
      <h2 className="resp-detail-title">
        {request.ref} · {request.title}
      </h2>
      <div className="sup-meta">
        <span className={`sup-status sup-status-${request.status.toLowerCase()}`}>{statusLabel(request.status)}</span>
        <span>{SUPPORT_KIND_LABELS[request.kind] || request.kind}</span>
        {request.isStaff && <span>{request.clientName}</span>}
      </div>
      <div className="da-tabs" role="tablist">
        {TAB_KEYS.map((key) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => onTab(key)}>
            {SUPPORT_TAB_INFO[key].label}
          </button>
        ))}
      </div>
      <div hidden={tab !== 'conversation'}>
        <Conversation request={request} onChanged={onChanged} />
      </div>
      <div hidden={tab !== 'details'}>
        <Details request={request} onChanged={onChanged} />
      </div>
    </>
  );
}

function FileLink({ path, name, size }: { path: string; name: string; size: number | null }) {
  const [error, setError] = useState('');
  return (
    <li>
      <button
        type="button"
        className="sup-file"
        onClick={async () => {
          const link = await supportFileLink(path);
          if (link) window.open(link, '_blank', 'noopener');
          else setError('The file could not be opened.');
        }}
      >
        {name}
      </button>
      <span className="resp-scope">{formatSize(size)}</span>
      {error && <span className="sup-error"> {error}</span>}
    </li>
  );
}

function Conversation({ request, onChanged }: { request: SupportRequest; onChanged: () => Promise<void> }) {
  const [reply, setReply] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fileKey, setFileKey] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const closed = request.status === 'CLOSED' && !request.isStaff;
  const filesFor = (messageId: string | null) => request.attachments.filter((file) => file.messageId === messageId);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!reply.trim() && files.length === 0) return;
    setSending(true);
    setError('');
    let messageId: string | null = null;
    if (reply.trim()) {
      const sent = await addSupportMessage(request.id, reply.trim());
      if (sent.error) {
        setSending(false);
        return setError(sent.error);
      }
      messageId = sent.id;
    }
    const problems = files.length ? await uploadSupportFiles(request, files, messageId) : [];
    setSending(false);
    if (problems.length) setError(`These files were not attached: ${problems.join('; ')}`);
    setReply('');
    setFiles([]);
    setFileKey((key) => key + 1);
    await onChanged();
  }

  async function setStatus(status: string) {
    const problem = await updateSupportRequest(request.id, { status });
    if (problem) setError(problem);
    else await onChanged();
  }

  return (
    <div className="sup-thread">
      <ol className="sup-messages">
        <li className="sup-message sup-from-person">
          <div className="sup-message-head">
            <strong>{request.requestedBy || 'Someone'}</strong> <span className="resp-scope">asked · {formatWhen(request.createdAt)}</span>
          </div>
          <div className="sup-message-body">{request.body || 'No description.'}</div>
          {filesFor(null).length > 0 && <ul className="sup-files">{filesFor(null).map((file) => <FileLink key={file.id} path={file.storagePath} name={file.fileName} size={file.sizeBytes} />)}</ul>}
        </li>
        {request.messages.map((message) => (
          <li key={message.id} className={`sup-message sup-from-${message.authorKind.toLowerCase()}`}>
            <div className="sup-message-head">
              <strong>{message.mine ? 'You' : message.authorName || 'Someone'}</strong>{' '}
              <span className="resp-scope">{AUTHOR_LABELS[message.authorKind] || message.authorKind} · {formatWhen(message.createdAt)}</span>
            </div>
            {message.bodyHtml ? (
              <div className="sup-message-body sup-message-html" dangerouslySetInnerHTML={{ __html: sanitizeSupportHtml(message.bodyHtml) }} />
            ) : (
              <div className="sup-message-body">{message.body}</div>
            )}
            {filesFor(message.id).length > 0 && <ul className="sup-files">{filesFor(message.id).map((file) => <FileLink key={file.id} path={file.storagePath} name={file.fileName} size={file.sizeBytes} />)}</ul>}
          </li>
        ))}
      </ol>

      {request.canReply && !closed ? (
        <form className="sup-reply" onSubmit={(event) => void send(event)}>
          <label className="sup-field">
            <span>Reply</span>
            <textarea className="text-input sup-textarea" rows={4} value={reply} onChange={(event) => setReply(event.target.value)} />
          </label>
          <label className="sup-field">
            <span>Attach files</span>
            <input key={fileKey} type="file" multiple onChange={(event) => setFiles(Array.from(event.target.files || []))} />
          </label>
          {error && <p role="alert" className="sup-error">{error}</p>}
          <div className="sup-actions">
            {!request.isStaff && !['RESOLVED', 'CLOSED'].includes(request.status) && (
              <button type="button" className="btn" onClick={() => void setStatus('RESOLVED')}>Mark resolved</button>
            )}
            {request.status === 'RESOLVED' && <button type="button" className="btn" onClick={() => void setStatus('OPEN')}>Reopen</button>}
            <button type="submit" className="btn btn-primary" disabled={sending || (!reply.trim() && files.length === 0)}>{sending ? 'Sending…' : 'Send reply'}</button>
          </div>
        </form>
      ) : (
        <p className="resp-note">{closed ? 'This request is closed. Use Ask for help to start a new one.' : 'You can read this request but not reply to it.'}</p>
      )}
    </div>
  );
}

function Details({ request, onChanged }: { request: SupportRequest; onChanged: () => Promise<void> }) {
  const [status, setStatus] = useState(request.status);
  const [priority, setPriority] = useState(request.priority);
  const [prUrl, setPrUrl] = useState(request.prUrl || '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    setStatus(request.status);
    setPriority(request.priority);
    setPrUrl(request.prUrl || '');
  }, [request.status, request.priority, request.prUrl]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    const problem = await updateSupportRequest(request.id, { status, priority, prUrl });
    setSaving(false);
    setMessage(problem || 'Saved.');
    if (!problem) await onChanged();
  }

  async function handOver(mode: 'AUTO' | 'HUMAN') {
    setSaving(true);
    const problem = await setSupportAgentMode(request.id, mode);
    setSaving(false);
    setMessage(problem || (mode === 'HUMAN' ? 'The support agent has stepped back.' : 'Handed back to the support agent.'));
    if (!problem) await onChanged();
  }

  const where = request.pagePath ? `${request.pagePath}${request.pageTab ? `?tab=${encodeURIComponent(request.pageTab)}` : ''}` : null;
  return (
    <div className="sup-details">
      <dl className="sup-facts">
        <dt>Client</dt><dd>{request.clientName}</dd>
        <dt>Status</dt><dd>{statusLabel(request.status)}</dd>
        <dt>Priority</dt><dd>{SUPPORT_PRIORITY_LABELS[request.priority] || request.priority}</dd>
        <dt>About</dt><dd>{SUPPORT_KIND_LABELS[request.kind] || request.kind}</dd>
        <dt>Filed by</dt><dd>{request.requestedBy || 'Someone'}, {formatWhen(request.createdAt)}</dd>
        <dt>Last activity</dt><dd>{formatWhen(request.lastMessageAt)}</dd>
        <dt>Page</dt><dd>{where ? <Link href={where}>{where}</Link> : 'Not recorded'}</dd>
        <dt>As Of date</dt><dd>{request.asOfDate || 'Today'}</dd>
        <dt>Knowledge date</dt><dd>{request.knowledgeDate ? formatWhen(request.knowledgeDate) : 'Now'}</dd>
        <dt>Fix</dt><dd>{request.prUrl ? <a href={request.prUrl} target="_blank" rel="noreferrer">{request.prUrl}</a> : 'None linked'}</dd>
      </dl>
      {request.isStaff && (
        <div className="sup-staff">
          <h4>Support agent</h4>
          <p className="sup-note">
            {request.agentMode === 'HUMAN'
              ? 'The support team is handling this request. The support agent reads nothing more on it until you hand it back.'
              : 'The support agent reads new requests and replies from the person, and answers, asks, logs a bug or enhancement, or hands the request to you.'}
          </p>
          {request.triage.length > 0 && (
            <ul className="sup-agent-passes">
              {request.triage.map((pass) => (
                <li key={pass.id} className="sup-agent-pass">
                  <div className="sup-agent-pass-head">
                    <span>{pass.outcome ? TRIAGE_OUTCOME_LABELS[pass.outcome] || pass.outcome : pass.status === 'FAILED' ? 'Failed' : 'Running'}</span>
                    {pass.confidence && <span className="resp-scope">{pass.confidence.toLowerCase()} confidence</span>}
                    <span className="resp-scope">{formatWhen(pass.startedAt)}</span>
                    {pass.workItemKind && (
                      <span className="resp-scope">
                        {pass.workItemKind === 'BUG' ? 'Bug' : 'Enhancement'}, {(pass.workItemStatus || '').toLowerCase().replace(/_/g, ' ')}
                        {pass.issueUrl && <> · <a href={pass.issueUrl} target="_blank" rel="noreferrer">issue</a></>}
                      </span>
                    )}
                  </div>
                  {pass.summary && <p className="sup-agent-pass-note">{pass.summary}</p>}
                  {pass.filesRead.length > 0 && (
                    <p className="sup-agent-pass-note">
                      Looked at: {pass.filesRead.map((file) => `${file.fileName} (${READ_HOW_LABELS[file.how] || file.how})`).join(', ')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="sup-actions">
            {request.agentMode === 'HUMAN' ? (
              <button type="button" className="btn" disabled={saving} onClick={() => void handOver('AUTO')}>Hand back to the agent</button>
            ) : (
              <button type="button" className="btn" disabled={saving} onClick={() => void handOver('HUMAN')}>Take over from the agent</button>
            )}
          </div>
        </div>
      )}
      {request.isStaff && (
        <form className="sup-staff" onSubmit={(event) => void save(event)}>
          <h4>Change as support</h4>
          <label className="sup-field">
            <span>Status</span>
            <select className="text-input" value={status} onChange={(event) => setStatus(event.target.value)}>
              {Object.entries(SUPPORT_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>Priority</span>
            <select className="text-input" value={priority} onChange={(event) => setPriority(event.target.value)}>
              {Object.entries(SUPPORT_PRIORITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>Pull request</span>
            <input className="text-input" type="url" value={prUrl} onChange={(event) => setPrUrl(event.target.value)} placeholder="https://github.com/…/pull/…" />
          </label>
          <div className="sup-actions">
            {message && <span className="resp-note">{message}</span>}
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      )}
    </div>
  );
}

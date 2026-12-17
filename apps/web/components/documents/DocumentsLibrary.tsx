'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  DOCUMENTS_GROUP_LABEL, STATUS_WORDS, codeWords, filedDate, findGroup, groupDocuments,
  type DocumentsGroupBy, type LibraryGroup,
} from '@tapestrai/graphql/src/lib/documents-tabs';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { DocumentStatus, RecordName, SECTION_FIELDS, shortDate, type DocumentRow, type DocumentSectionRow } from './shared';
import type { AskScope } from './DocumentsAsk';

const DELETE_DOCUMENT = 'mutation($id: ID!) { deleteDocument(id: $id) { success errors { message } } }';
const REPROCESS_DOCUMENT = 'mutation($id: ID!) { reprocessDocument(id: $id) { document { id } errors { message } } }';
const SECTIONS_QUERY = `query($id: ID!) { document(id: $id) { id sections { ${SECTION_FIELDS} } } }`;

/**
 * Each document's outline as last read, by document id and passage count, so going back to a document
 * shows it at once. A document read again has a new passage count, so its outline is asked for afresh.
 */
const outlines = new Map<string, DocumentSectionRow[]>();
const outlineKey = (document: DocumentRow) => `${document.id}:${document.chunkCount}`;

type StatusFilter = 'all' | 'ready' | 'waiting' | 'failed';
const STATUS_FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'ready', label: 'Ready' },
  { key: 'waiting', label: 'Waiting' },
  { key: 'failed', label: 'Could not be read' },
];

function statusMatches(document: DocumentRow, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'ready') return document.status === 'READY';
  if (filter === 'failed') return document.status === 'FAILED';
  return document.status === 'RECEIVED' || document.status === 'PROCESSING';
}

/** How one fact of a document is known: where it was set, and the document's other facts beside it. */
function factHow(document: DocumentRow, title: string, value: string, formula: string, rows?: Derivation['rows']): () => Derivation {
  return () => ({
    title: `${title}: ${document.title}`,
    value,
    formula,
    rows: rows ?? [
      { label: 'Type', value: document.typeName },
      { label: 'Document date', value: document.documentDate || 'None given' },
      { label: 'Added', value: shortDate(document.createdAt) },
      { label: 'File', value: document.fileName },
    ],
  });
}

const DATE_FORMULA = 'The date written on the document, given when it was added. A document with none is filed under the day it was added.';
const TYPE_FORMULA = 'The document type chosen when the document was added. Its published template places the document’s headings on sections.';
const RECORDS_FORMULA = 'The records linked to the document, when it was added or on its page, with what each record is to it.';
const STATUS_FORMULA = 'Where the document is in being read: waiting for the job worker, being read, ready to search, or could not be read.';

function countHow(group: LibraryGroup, byId: Map<string, DocumentRow>): () => Derivation {
  return () => ({
    title: group.label,
    formula: 'The documents filed under this group that your dates let in.',
    rows: group.documentIds.slice(0, 40).map((id) => {
      const document = byId.get(id);
      return { label: document?.title || id, sub: document?.typeName, value: document ? filedDate(document).date : '' };
    }),
    more: Math.max(0, group.documentIds.length - 40),
  });
}

/** Whether the group, or a group or document under it, matches the search. */
function matches(group: LibraryGroup, byId: Map<string, DocumentRow>, text: string): boolean {
  if (!text) return true;
  if (group.label.toLowerCase().includes(text)) return true;
  if (group.children.some((child) => matches(child, byId, text))) return true;
  return group.documentIds.some((id) => {
    const document = byId.get(id);
    return Boolean(document && (document.title.toLowerCase().includes(text) || document.fileName.toLowerCase().includes(text)));
  });
}

/** The keys of the groups that hold the item, so the tree opens to it. */
function pathTo(groups: readonly LibraryGroup[], key: string, documentId: string | null, trail: string[] = []): string[] | null {
  for (const group of groups) {
    const here = [...trail, group.key];
    if (group.key === key) return here;
    const inner = pathTo(group.children, key, documentId, here);
    if (inner) return inner;
    if (documentId && group.children.length === 0 && group.documentIds.includes(documentId)) return here;
  }
  return null;
}

export function DocumentsLibrary({ documents, by, item, onGroupBy, onPick, onAsk, onChanged }: {
  /** The documents the user's dates let in; null while they load. */
  documents: DocumentRow[] | null;
  by: DocumentsGroupBy;
  item: string | null;
  onGroupBy: (by: DocumentsGroupBy) => void;
  onPick: (item: string | null) => void;
  onAsk: (scope: AskScope) => void;
  onChanged: (notice: string, problem?: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [tagFilter, setTagFilter] = useState('');

  const list = useMemo(() => documents || [], [documents]);
  const byId = useMemo(() => new Map(list.map((document) => [document.id, document])), [list]);
  const groups = useMemo(() => groupDocuments(list, by), [list, by]);
  const pickedId = item?.startsWith('doc:') ? item.slice(4) : null;
  const picked = pickedId ? byId.get(pickedId) || null : null;
  const group = item && !pickedId ? findGroup(groups, item) : null;

  // Open the tree to the item in the URL.
  useEffect(() => {
    if (!item) return;
    const path = pathTo(groups, item, pickedId);
    if (path) setOpen((current) => new Set([...current, ...path.filter((key) => key !== item || pickedId)]));
  }, [groups, item, pickedId]);

  const text = search.trim().toLowerCase();
  const toggle = (key: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  const listed = (group ? group.documentIds.map((id) => byId.get(id)!).filter(Boolean) : [...list].sort((a, b) => (filedDate(a).date < filedDate(b).date ? 1 : -1)));
  const documentTags = [...new Set(listed.flatMap((document) => document.tags))].sort();
  const rows = listed.filter((document) => statusMatches(document, statusFilter) && (!tagFilter || document.tags.includes(tagFilter)));

  const renderDocument = (document: DocumentRow, depth: number) => {
    const key = `doc:${document.id}`;
    const selected = item === key;
    if (text && !document.title.toLowerCase().includes(text) && !document.fileName.toLowerCase().includes(text) && depth > 0) return null;
    return (
      <li key={`${key}:${depth}`} role="treeitem" aria-selected={selected}>
        <div className={`resp-node dw-leaf${selected ? ' is-selected' : ''}`} style={{ paddingLeft: 12 + depth * 14 }}>
          <button type="button" className="resp-pick" aria-current={selected ? 'true' : undefined} onClick={() => onPick(key)}>
            <span className="resp-node-name">{document.title}</span>
            <span className="resp-scope">{[document.typeName, shortDate(filedDate(document).date)].join(' · ')}</span>
          </button>
        </div>
      </li>
    );
  };

  const renderGroup = (node: LibraryGroup, depth: number): React.ReactNode => {
    if (!matches(node, byId, text)) return null;
    if (by === 'name') return renderDocument(byId.get(node.documentIds[0])!, 0);
    const expanded = open.has(node.key) || Boolean(text);
    const selected = item === node.key;
    return (
      <li key={node.key} role="treeitem" aria-expanded={expanded} aria-selected={selected}>
        <div className={`resp-node${depth === 0 ? ' resp-node-type' : ''}${selected ? ' is-selected' : ''}`} style={{ paddingLeft: depth * 14 }}>
          <button type="button" className="resp-caret" aria-label={expanded ? `Close ${node.label}` : `Open ${node.label}`} onClick={() => toggle(node.key)}>
            {expanded ? '▾' : '▸'}
          </button>
          <button type="button" className="resp-pick" aria-current={selected ? 'true' : undefined} onClick={() => onPick(node.key)}>
            <span className="resp-node-name">{node.label}</span>
            <span className="resp-scope"><Derived name={`Documents in ${node.label}`} how={countHow(node, byId)}>{node.documentIds.length}</Derived></span>
          </button>
        </div>
        {expanded && (
          <ul role="group">
            {node.children.length > 0
              ? node.children.map((child) => renderGroup(child, depth + 1))
              : node.documentIds.map((id) => byId.get(id)).filter(Boolean).map((document) => renderDocument(document!, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  const act = async (mutation: string, name: string, document: DocumentRow, done: string) => {
    const { data, error } = await graphqlMutation<Record<string, { errors: Array<{ message: string }> }>>(mutation, { id: document.id });
    const problem = error?.message || data?.[name]?.errors[0]?.message;
    onChanged(done, problem || undefined);
  };
  const reread = (document: DocumentRow) => act(REPROCESS_DOCUMENT, 'reprocessDocument', document, `"${document.title}" is queued to be read again.`);
  const remove = (document: DocumentRow) => {
    if (!window.confirm(`Delete "${document.title}"? Its file, sections and passages are deleted. This cannot be undone.`)) return;
    if (item === `doc:${document.id}`) onPick(null);
    act(DELETE_DOCUMENT, 'deleteDocument', document, `"${document.title}" was deleted.`);
  };

  const title = picked ? picked.title : group ? group.label : 'All documents';

  return (
    <div className="resp-split dw-split">
      <div className="resp-pane dw-pane">
        <div className="dw-groupby" role="group" aria-label="Group by">
          <span>Group by</span>
          {(Object.keys(DOCUMENTS_GROUP_LABEL) as DocumentsGroupBy[]).map((key) => (
            <button key={key} type="button" className={by === key ? 'on' : ''} aria-pressed={by === key} onClick={() => onGroupBy(key)}>{DOCUMENTS_GROUP_LABEL[key]}</button>
          ))}
        </div>
        <div className="dw-search">
          <input className="text-input" type="search" value={search} placeholder="Find a document or group" aria-label="Find a document or group" onChange={(event) => setSearch(event.target.value)} />
        </div>
        <ul className="resp-tree" role="tree" aria-label={`Documents by ${DOCUMENTS_GROUP_LABEL[by].toLowerCase()}`}>
          <li role="treeitem" aria-selected={!item}>
            <div className={`resp-node resp-node-type${!item ? ' is-selected' : ''}`}>
              <button type="button" className="resp-pick dw-root" aria-current={!item ? 'true' : undefined} onClick={() => onPick(null)}>
                <span className="resp-node-name">All documents</span>
                <span className="resp-scope">{documents ? <Derived name="All documents" how={countHow({ key: 'all', label: 'All documents', documentIds: list.map((document) => document.id), children: [] }, byId)}>{list.length}</Derived> : ''}</span>
              </button>
            </div>
          </li>
          {!documents && <li className="resp-tree-note dw-note">Loading documents…</li>}
          {documents && list.length === 0 && <li className="resp-tree-note dw-note">No documents yet.</li>}
          {groups.map((node) => renderGroup(node, 0))}
        </ul>
      </div>

      <div className="resp-detail dw-detail">
        {picked ? (
          <DocumentCard document={picked} onAsk={() => onAsk({ kind: 'documents', label: picked.title, documentIds: [picked.id] })} onReread={() => reread(picked)} onDelete={() => remove(picked)} />
        ) : (
          <>
            <div className="dw-head">
              <div>
                <h2 className="resp-detail-title">{title}</h2>
                <p className="dw-sub">
                  {group ? `${DOCUMENTS_GROUP_LABEL[by]} · ` : ''}
                  {documents ? `${listed.length} ${listed.length === 1 ? 'document' : 'documents'}, newest first` : 'Loading…'}
                </p>
              </div>
              {listed.length > 0 && (
                <button type="button" className="btn" onClick={() => onAsk(group
                  ? { kind: 'documents', label: `${DOCUMENTS_GROUP_LABEL[by]}: ${group.label}`, documentIds: group.documentIds }
                  : { kind: 'all' })}>
                  Ask about {group ? (listed.length === 1 ? 'this document' : `these ${listed.length}`) : 'every document'}
                </button>
              )}
            </div>
            <div className="dw-toolbar">
              <div className="dw-seg" role="group" aria-label="Status">
                {STATUS_FILTERS.map((filter) => (
                  <button key={filter.key} type="button" className={statusFilter === filter.key ? 'on' : ''} aria-pressed={statusFilter === filter.key} onClick={() => setStatusFilter(filter.key)}>
                    {filter.label}
                  </button>
                ))}
              </div>
              {documentTags.length > 0 && (
                <label className="dw-tagpick">
                  <span>Tagged</span>
                  <select className="text-input" value={tagFilter} onChange={(event) => setTagFilter(event.target.value)}>
                    <option value="">Any tag</option>
                    {documentTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                  </select>
                </label>
              )}
            </div>
            {documents && rows.length === 0 && <p className="dw-empty">{listed.length === 0 ? 'No documents here yet. Choose Add a document to add one.' : 'No document here matches the filter.'}</p>}
            {rows.length > 0 && (
              <div className="dw-tablebox">
                <table className="dw-table">
                  <thead>
                    <tr>
                      <th>Document</th>
                      <th>Type</th>
                      <th>Records</th>
                      <th>Date</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((document) => {
                      const filed = filedDate(document);
                      return (
                        <tr key={document.id}>
                          <td>
                            <button type="button" className="dw-doclink" onClick={() => onPick(`doc:${document.id}`)}>{document.title}</button>
                            <div className="dw-meta">
                              <Derived name={`Size of ${document.title}`} how={factHow(document, 'Size', `${document.pageCount ?? 0} pages, ${document.chunkCount} passages`, 'Pages are counted from the file as it was read. Passages are the pieces of text search reads; each sits under one heading.', [
                                { label: 'Pages', value: String(document.pageCount ?? 'None') },
                                { label: 'Passages', value: String(document.chunkCount) },
                                { label: 'Searchable by meaning', value: `${document.embeddedCount} of ${document.chunkCount}` },
                                { label: 'File', value: document.fileName },
                              ])}>
                                {[document.fileName, document.pageCount ? `${document.pageCount} pages` : null, document.chunkCount ? `${document.chunkCount} passages` : null].filter(Boolean).join(' · ')}
                              </Derived>
                              <Link href={`/documents/${document.id}`} className="dw-open">Open</Link>
                            </div>
                          </td>
                          <td>
                            <Derived name={`Type of ${document.title}`} how={factHow(document, 'Type', document.typeName, TYPE_FORMULA)}>{document.typeName}</Derived>
                          </td>
                          <td>
                            {document.entities.length === 0 ? <span className="dw-meta">Not linked</span> : document.entities.map((entity) => (
                              <div key={`${entity.entityId}:${entity.role}`} className="dw-record">
                                <Derived name={`${entity.entityName} on ${document.title}`} how={factHow(document, 'Linked records', `${document.entities.length}`, RECORDS_FORMULA, document.entities.map((link) => ({ label: link.entityName, sub: codeWords(link.domainCode), value: codeWords(link.role) })))}>
                                  <RecordName link={entity} />
                                </Derived>
                                <span className="dw-meta"> {codeWords(entity.role).toLowerCase()}</span>
                              </div>
                            ))}
                          </td>
                          <td className="dw-nowrap">
                            <Derived name={`Date of ${document.title}`} how={factHow(document, 'Date', filed.date, DATE_FORMULA)}>{shortDate(filed.date)}</Derived>
                            <div className="dw-meta">{filed.own ? `Added ${shortDate(document.createdAt)}` : 'Day added'}</div>
                          </td>
                          <td>
                            <Derived name={`Status of ${document.title}`} how={factHow(document, 'Status', STATUS_WORDS[document.status] || document.status, STATUS_FORMULA, [
                              { label: 'Status', value: STATUS_WORDS[document.status] || document.status },
                              { label: 'Passages', value: String(document.chunkCount) },
                              { label: 'Searchable by meaning', value: `${document.embeddedCount} of ${document.chunkCount}` },
                              { label: 'Read', value: document.processedAt ? shortDate(document.processedAt) : 'Not yet' },
                            ])}>
                              <span className={`dw-status dw-status-${document.status.toLowerCase()}`}>{STATUS_WORDS[document.status] || document.status}</span>
                            </Derived>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** One document chosen in the tree: what it is, what it is about, and its outline. */
function DocumentCard({ document, onAsk, onReread, onDelete }: { document: DocumentRow; onAsk: () => void; onReread: () => void; onDelete: () => void }) {
  const key = outlineKey(document);
  const [sections, setSections] = useState<DocumentSectionRow[] | null>(() => outlines.get(key) || null);
  useEffect(() => {
    let cancelled = false;
    const kept = outlines.get(key);
    setSections(kept || null);
    if (kept) return undefined;
    graphqlQuery<{ document: { id: string; sections: DocumentSectionRow[] } | null }, { id: string }>(SECTIONS_QUERY, { id: document.id }, 'network-only').then(({ data, error }) => {
      const read = data?.document?.sections || [];
      if (!error && data?.document) outlines.set(key, read);
      if (!cancelled) setSections(read);
    });
    return () => {
      cancelled = true;
    };
  }, [document.id, key]);

  const filed = filedDate(document);
  const facts: Array<{ label: string; value: string; formula: string }> = [
    { label: 'Type', value: document.typeName, formula: TYPE_FORMULA },
    { label: 'Template', value: document.templateVersion ? `Version ${document.templateVersion}` : 'None yet', formula: 'The published template of the type the document was tagged against when it was last read.' },
    { label: 'Document date', value: document.documentDate ? shortDate(document.documentDate) : 'None given', formula: DATE_FORMULA },
    { label: 'Added', value: shortDate(document.createdAt), formula: 'The day the file was added. Your Known date leaves out documents added after it.' },
    { label: 'Pages', value: document.pageCount ? String(document.pageCount) : 'None', formula: 'Pages counted from the file as it was read.' },
    { label: 'Passages', value: `${document.chunkCount}`, formula: 'The pieces of text search reads; each sits under one heading.' },
    { label: 'Searchable by meaning', value: `${document.embeddedCount} of ${document.chunkCount}`, formula: 'Passages with a vector from the embedding service. The rest are found by their words only.' },
  ];
  const top = (sections || []).filter((section) => section.level <= 1);
  const outline = top.length > 0 ? top : sections || [];

  return (
    <div className="dw-card">
      <div className="dw-head">
        <div>
          <span className="da-chip">{document.typeName}</span>
          <h2 className="resp-detail-title">{document.title}</h2>
          <p className="dw-sub">{document.fileName} · filed under {shortDate(filed.date)}{filed.own ? '' : ' (the day it was added)'}</p>
        </div>
        <div className="dw-cardactions">
          <Link href={`/documents/${document.id}`} className="btn btn-primary">Open document</Link>
          <button type="button" className="btn" onClick={onAsk}>Ask about this document</button>
        </div>
      </div>

      <section className="dw-sec">
        <h3>About this document</h3>
        <dl className="dw-facts">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd><Derived name={`${fact.label}: ${document.title}`} how={factHow(document, fact.label, fact.value, fact.formula)}>{fact.value}</Derived></dd>
            </div>
          ))}
          <div>
            <dt>Status</dt>
            <dd><DocumentStatus document={document} /></dd>
          </div>
        </dl>
        {document.tags.length > 0 && <p className="dw-meta">Tags: {document.tags.join(', ')}</p>}
      </section>

      <section className="dw-sec">
        <h3>Records it is about</h3>
        {document.entities.length === 0 ? <p className="dw-empty">Not linked to a record. Link one on the document&rsquo;s page.</p> : (
          <ul className="dw-records">
            {document.entities.map((entity) => (
              <li key={`${entity.entityId}:${entity.role}`}>
                <Derived name={`${entity.entityName} on ${document.title}`} how={factHow(document, 'Linked records', `${document.entities.length}`, RECORDS_FORMULA, document.entities.map((link) => ({ label: link.entityName, sub: codeWords(link.domainCode), value: codeWords(link.role) })))}>
                  <RecordName link={entity} />
                </Derived>
                <span className="dw-meta">{codeWords(entity.role)}{entity.domainCode ? ` · ${codeWords(entity.domainCode)}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="dw-sec">
        <h3>Sections</h3>
        {sections === null && <p className="dw-empty">Reading the outline…</p>}
        {sections && sections.length === 0 && <p className="dw-empty">No sections yet. They appear once the document has been read.</p>}
        {outline.length > 0 && (
          <ol className="dw-outline">
            {outline.slice(0, 60).map((section) => (
              <li key={section.id}>
                <Link href={`/documents/${document.id}?at=${section.charStart}`}>{[section.number, section.heading].filter(Boolean).join(' ')}</Link>
                <span className="dw-meta">
                  <Derived name={`Passages in ${section.heading}`} how={() => ({ title: section.heading, value: String(section.chunkCount), formula: 'The passages read under this heading.', rows: [{ label: 'Passages', value: String(section.chunkCount) }, { label: 'Template section', value: section.templateSectionCode ? codeWords(section.templateSectionCode) : 'Not placed' }] })}>
                    {section.chunkCount} {section.chunkCount === 1 ? 'passage' : 'passages'}
                  </Derived>
                  {section.templateSectionCode ? ` · ${codeWords(section.templateSectionCode)}` : ''}
                </span>
              </li>
            ))}
          </ol>
        )}
        {outline.length > 60 && <p className="dw-meta">and {outline.length - 60} more on the document&rsquo;s page.</p>}
      </section>

      <div className="dw-footactions">
        <button type="button" className="btn btn-sm" onClick={onReread}>Read again</button>
        <button type="button" className="btn btn-sm dw-danger" onClick={onDelete}>Delete</button>
      </div>
    </div>
  );
}

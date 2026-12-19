'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  documentsAtDates, documentsTabs, libraryTotals,
  type AskTurn, type DocumentsGroupBy,
} from '@tapestrai/graphql/src/lib/documents-tabs';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { useOpenedTabs, usePublishAssist, usePublishTabs, usePublishViewContext } from '@/lib/view-context';
import { useVisiblePolling } from '@/lib/use-visible-polling';
import { DOCUMENT_FIELDS, TYPE_FIELDS, type DocumentRow, type DocumentTypeRow, type EntityLink } from './shared';
import { DocumentsLibrary } from './DocumentsLibrary';
import { DocumentsAsk, type AskScope, type AskTurnView } from './DocumentsAsk';
import { COMPARE_MAX, DocumentsCompare, type Compared } from './DocumentsCompare';
import { AddDocumentDrawer } from './AddDocumentDrawer';

const PAGE_QUERY = `
  query Documents {
    documents(first: 500) { ${DOCUMENT_FIELDS} }
    documentTypes { ${TYPE_FIELDS} }
    documentTags { tag chunks }
  }
`;

type PageTab = 'library' | 'ask' | 'compare';
const PAGE_TABS: PageTab[] = ['library', 'ask', 'compare'];
const GROUPINGS: DocumentsGroupBy[] = ['type', 'record', 'date', 'name'];
const TURNS_KEY = 'documents.ask.turns';

/** How a count of documents is worked out: the documents it counts. */
export function documentsHow(title: string, formula: string, documents: readonly DocumentRow[], value?: (document: DocumentRow) => string): () => Derivation {
  return () => ({
    title,
    formula,
    rows: documents.slice(0, 40).map((document) => ({ label: document.title, sub: document.typeName, value: value ? value(document) : '1' })),
    more: Math.max(0, documents.length - 40),
  });
}

/**
 * The Documents page: Library (pick a group or a document in the tree, see it in the panel)
 * Ask (questions across the documents, each answer with the passages it rests on) and Compare
 * (analyzed agreements, ticked in its own rail, side by side; loaded once the tab is opened).
 * Laid out as Accounting is: a pinned ribbon and tab menu, a tree beside one panel. The open
 * tab, the grouping, the tree item and the documents compared are in the URL (?tab=, ?by=,
 * ?item=, ?compare=). Every tab is
 * published to the assistant from documentsTabs, the builder read_surface uses too.
 */
export function DocumentsWorkspace() {
  const pathname = usePathname();
  const params = useSearchParams();
  const tab: PageTab = PAGE_TABS.includes(params.get('tab') as PageTab) ? params.get('tab') as PageTab : 'library';
  const by: DocumentsGroupBy = GROUPINGS.includes(params.get('by') as DocumentsGroupBy) ? params.get('by') as DocumentsGroupBy : 'type';
  const item = params.get('item');
  const compareParam = params.get('compare') || '';
  const compareIds = useMemo(() => [...new Set(compareParam.split(',').filter(Boolean))].slice(0, COMPARE_MAX), [compareParam]);
  const opened = useOpenedTabs(tab);
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);

  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [types, setTypes] = useState<DocumentTypeRow[]>([]);
  const [tags, setTags] = useState<Array<{ tag: string; chunks: number }>>([]);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [adding, setAdding] = useState<{ entities: EntityLink[]; error?: string } | null>(null);
  const [scope, setScope] = useState<AskScope>({ kind: 'all' });
  const [turns, setTurns] = useState<AskTurnView[]>([]);
  // The Compare tab's comparison: undefined until the tab is opened and has loaded.
  const [compared, setCompared] = useState<Compared | null | undefined>(undefined);

  // The conversation lasts the browser session, so a reload or a visit to a document keeps it.
  useEffect(() => {
    try {
      const kept = window.sessionStorage.getItem(TURNS_KEY);
      if (kept) setTurns(JSON.parse(kept));
    } catch { /* nothing kept */ }
  }, []);
  const keepTurns = useCallback((next: AskTurnView[] | ((current: AskTurnView[]) => AskTurnView[])) => {
    setTurns((current) => {
      const value = typeof next === 'function' ? next(current) : next;
      try { window.sessionStorage.setItem(TURNS_KEY, JSON.stringify(value.slice(-20))); } catch { /* full */ }
      return value;
    });
  }, []);

  const load = useCallback(async () => {
    const response = await graphqlQuery<{ documents: DocumentRow[]; documentTypes: DocumentTypeRow[]; documentTags: Array<{ tag: string; chunks: number }> }, Record<string, never>>(PAGE_QUERY, {}, 'network-only');
    if (response.aborted) return;
    if (response.error) {
      setMessage(response.error.message);
      setDocuments((current) => current ?? []);
    } else if (response.data) {
      setDocuments(response.data.documents);
      setTypes(response.data.documentTypes);
      setTags(response.data.documentTags);
      setMessage('');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // While a document is being read, keep its progress current.
  const busy = (documents || []).some((document) => document.status === 'RECEIVED' || document.status === 'PROCESSING');
  useVisiblePolling(load, 5000, busy);

  // Arriving from a record's Documents tab (/documents?link=<record id>): open the form with that record already linked.
  const linkId = params.get('link');
  useEffect(() => {
    if (!linkId) return undefined;
    let cancelled = false;
    graphqlQuery<{ entity: { id: string; entityName: string; entityCode: string; domainCode: string; domainName: string } | null }, { id: string }>(
      'query($id: ID) { entity(id: $id) { id entityName entityCode domainCode domainName } }', { id: linkId }, 'network-only',
    ).then(({ data }) => {
      if (cancelled) return;
      const record = data?.entity;
      setAdding({
        entities: record ? [{ entityId: record.id, entityName: record.entityName, entityCode: record.entityCode, domainCode: record.domainCode, typeName: record.domainName, role: 'SUBJECT' }] : [],
        error: record ? undefined : 'The record to link was not found. You can still add the document and link a record below.',
      });
    });
    return () => {
      cancelled = true;
    };
  }, [linkId]);

  const writeUrl = useCallback((next: { tab?: PageTab; by?: DocumentsGroupBy; item?: string | null; link?: null; compare?: string[] }) => {
    const query = new URLSearchParams(params.toString());
    if (next.tab) {
      if (next.tab === 'library') query.delete('tab');
      else query.set('tab', next.tab);
    }
    if (next.by) {
      if (next.by === 'type') query.delete('by');
      else query.set('by', next.by);
    }
    if (next.item !== undefined) {
      if (next.item) query.set('item', next.item);
      else query.delete('item');
    }
    if (next.link === null) query.delete('link');
    if (next.compare) {
      if (next.compare.length) query.set('compare', next.compare.join(','));
      else query.delete('compare');
    }
    const search = query.toString();
    // History API, not router.replace: the tab, grouping and tree item are read on this page alone, and
    // router.replace waits for the server to render the whole page again (sign-in check, app menus)
    // before the click shows. Passed null, Next copies its own state in and updates useSearchParams.
    window.history.replaceState(null, '', search ? `${pathname}?${search}` : pathname);
  }, [params, pathname]);

  const atDates = useMemo(() => documentsAtDates(documents || [], { asOfDate, knowledgeDate }), [documents, asOfDate, knowledgeDate]);
  const shown = atDates.shown;
  const totals = useMemo(() => libraryTotals(shown), [shown]);
  const leftOut = atDates.addedAfterKnown.length + atDates.datedAfterAsOf.length;

  const asked: AskTurn[] = useMemo(() => turns.filter((turn) => !turn.pending).map((turn) => ({
    question: turn.question,
    scope: turn.scopeLabel,
    summary: turn.summary,
    note: turn.note,
    sources: turn.sources.map((source) => ({ n: source.n, documentTitle: source.documentTitle, section: source.section, page: source.page, quote: source.quote })),
  })), [turns]);

  // documentsTabs is given every document, so it applies the dates itself and counts what they leave out.
  const published = useMemo(
    () => documentsTabs({ documents, dates: { asOfDate, knowledgeDate }, groupBy: by, selected: item, asked, compared }),
    [documents, asOfDate, knowledgeDate, by, item, asked, compared],
  );
  usePublishTabs(published);
  usePublishViewContext({ activity: 'viewing', kind: 'documents', label: 'Documents', summary: 'Stored documents by type, record, date or name, questions asked across them, and analyzed agreements compared side by side' });
  usePublishAssist(documents ? {
    summary: `${totals.documents} documents (${totals.pages.toLocaleString()} pages) across ${totals.types} types and ${totals.records} records${leftOut ? `; ${leftOut} left out at your dates` : ''}.`,
    suggestions: [
      'Which documents are linked to each fund?',
      'Which documents are still waiting to be read, or could not be read?',
      'What document types do we hold, and how many of each?',
    ],
  } : null);

  const openAsk = (next: AskScope) => {
    setScope(next);
    writeUrl({ tab: 'ask' });
  };

  const typeName = (code: string) => types.find((type) => type.typeCode === code)?.typeName || code;

  return (
    <div className="view-fade da dw">
      <div className="da-stick">
        <header className="da-ribbon">
          <div className="da-title">
            <span className="da-chip">Library</span>
            <h1>Documents</h1>
            <p>Agreements, statements and reports, read into sections you can browse and ask questions of.</p>
          </div>
          <div className="da-facts five">
            <div className="da-fact big">
              <span>Documents</span>
              <strong>{documents ? <Derived name="Documents" how={documentsHow('Documents', 'Every document this client stores that your dates let in: added on or before the Known date, and not dated after the As Of date.', shown)}>{totals.documents}</Derived> : '—'}</strong>
              <small>{documents ? <><Derived name="Document types" how={documentsHow('Document types', 'The document types the documents shown are filed under, each counted once.', shown, (document) => document.typeName)}>{totals.types}</Derived> types</> : ''}</small>
            </div>
            <div className="da-fact">
              <span>Pages</span>
              <strong>{documents ? <Derived name="Pages" how={documentsHow('Pages', 'The pages of every document shown, added up. A file with no pages (a spreadsheet, a web page) counts none.', shown, (document) => String(document.pageCount ?? 0))}>{totals.pages.toLocaleString()}</Derived> : '—'}</strong>
              <small>{documents ? <><Derived name="Passages" how={documentsHow('Passages', 'The passages search reads across every document shown, added up.', shown, (document) => String(document.chunkCount))}>{totals.passages.toLocaleString()}</Derived> passages</> : ''}</small>
            </div>
            <div className="da-fact">
              <span>Linked records</span>
              <strong>{documents ? <Derived name="Linked records" how={() => {
                const records = new Map<string, { name: string; count: number }>();
                for (const document of shown) for (const entity of document.entities) {
                  const row = records.get(entity.entityId) || { name: entity.entityName, count: 0 };
                  row.count += 1;
                  records.set(entity.entityId, row);
                }
                return { title: 'Linked records', formula: 'The records the documents shown are about, each counted once, with how many documents each has.', rows: [...records.values()].slice(0, 40).map((row) => ({ label: row.name, value: String(row.count) })), more: Math.max(0, records.size - 40) };
              }}>{totals.records}</Derived> : '—'}</strong>
              <small>records with a document</small>
            </div>
            <div className="da-fact">
              <span>Waiting to be read</span>
              <strong className={totals.waiting ? 'dn' : ''}>{documents ? <Derived name="Waiting to be read" how={documentsHow('Waiting to be read', 'Documents received or being read: not searchable yet.', shown.filter((document) => document.status === 'RECEIVED' || document.status === 'PROCESSING'), (document) => document.status === 'PROCESSING' ? 'Being read' : 'Waiting')}>{totals.waiting}</Derived> : '—'}</strong>
              <small>{documents ? <><Derived name="Could not be read" how={documentsHow('Could not be read', 'Documents the reader failed on, with the reason on each document.', shown.filter((document) => document.status === 'FAILED'), (document) => document.message || 'Failed')}>{totals.failed}</Derived> could not be read</> : ''}</small>
            </div>
            <div className="da-fact dw-actions">
              <button type="button" className="btn btn-primary" onClick={() => setAdding({ entities: [] })}>Add a document</button>
              <Link href="/admin/document-templates" className="btn">Types and templates</Link>
            </div>
          </div>
        </header>
        <div className="da-tabs" role="tablist" aria-label="Documents">
          <button type="button" role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'on' : ''} onClick={() => writeUrl({ tab: 'library' })}>Library</button>
          <button type="button" role="tab" aria-selected={tab === 'ask'} className={tab === 'ask' ? 'on' : ''} onClick={() => writeUrl({ tab: 'ask' })}>
            Ask{turns.length > 0 ? <span className="dw-count">{turns.length}</span> : null}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'compare'} className={tab === 'compare' ? 'on' : ''} onClick={() => writeUrl({ tab: 'compare' })}>
            Compare{compareIds.length > 0 ? <span className="dw-count">{compareIds.length}</span> : null}
          </button>
        </div>
      </div>

      {message && <div role="alert" className="dw-alert">{message}</div>}
      {notice && <div role="status" className="dw-notice">{notice} <button type="button" className="dw-linkbtn" onClick={() => setNotice('')}>Dismiss</button></div>}
      {documents && leftOut > 0 && (
        <p className="dw-leftout">
          <Derived name="Left out at your dates" how={documentsHow('Left out at your dates', 'Documents added after the Known date in the top bar, or dated after its As Of date. Move either date to include them.', [...atDates.addedAfterKnown, ...atDates.datedAfterAsOf], (document) => atDates.addedAfterKnown.includes(document) ? `Added ${document.createdAt.slice(0, 10)}` : `Dated ${document.documentDate}`)}>
            {leftOut} {leftOut === 1 ? 'document is' : 'documents are'} left out
          </Derived>
          {': '}
          {[
            atDates.addedAfterKnown.length ? `${atDates.addedAfterKnown.length} added after your Known date (${knowledgeDate})` : null,
            atDates.datedAfterAsOf.length ? `${atDates.datedAfterAsOf.length} dated after your As Of date (${asOfDate})` : null,
          ].filter(Boolean).join(' and ')}.
        </p>
      )}

      <div hidden={tab !== 'library'}>
        <DocumentsLibrary
          documents={documents ? shown : null}
          by={by}
          item={item}
          onGroupBy={(next) => writeUrl({ by: next, item: null })}
          onPick={(next) => writeUrl({ item: next })}
          onAsk={openAsk}
          onChanged={(text, problem) => {
            setMessage(problem || '');
            setNotice(problem ? '' : text);
            load();
          }}
        />
      </div>
      <div hidden={tab !== 'ask'}>
        <DocumentsAsk
          documents={shown}
          types={types}
          tags={tags}
          scope={scope}
          onScope={setScope}
          turns={turns}
          onTurns={keepTurns}
          leftOutIds={leftOut > 0 ? shown.map((document) => document.id) : null}
          typeName={typeName}
        />
      </div>
      {opened.has('compare') && (
        <div hidden={tab !== 'compare'}>
          <DocumentsCompare
            chosen={compareIds}
            onChoose={(ids) => writeUrl({ compare: ids })}
            types={types}
            asOfDate={asOfDate}
            knowledgeDate={knowledgeDate}
            onCompared={setCompared}
          />
        </div>
      )}

      {adding && (
        <AddDocumentDrawer
          types={types}
          entities={adding.entities}
          error={adding.error}
          onClose={() => {
            setAdding(null);
            if (linkId) writeUrl({ link: null });
          }}
          onAdded={(text) => {
            setNotice(text);
            setAdding(null);
            if (linkId) writeUrl({ link: null });
            load();
          }}
        />
      )}
    </div>
  );
}


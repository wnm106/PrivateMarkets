'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { codeWords } from '@tapestrai/graphql/src/lib/documents-tabs';
import { Derived } from '@/components/detail/DerivedValue';
import { graphqlQuery } from '@/lib/graphql';
import { askDocuments, type DocumentAnswer } from './AnswerView';
import { tagLabel, type DocumentRow, type DocumentTypeRow } from './shared';

/** What a question is asked across. */
export type AskScope =
  | { kind: 'all' }
  | { kind: 'type'; code: string; label: string }
  | { kind: 'record'; entityId: string; label: string }
  | { kind: 'documents'; label: string; documentIds: string[] };

export interface AskSourceView {
  n: number;
  documentId: string;
  documentTitle: string;
  section: string;
  page: number | null;
  /** The first passage's words, the document's own. */
  quote: string;
  charStart: number;
  passages: Array<{ text: string; page: number | null; clause: string | null; charStart: number; summary: string | null }>;
  more: boolean;
}

export interface AskTurnView {
  id: string;
  question: string;
  scopeLabel: string;
  mode: 'answer' | 'passages';
  askedAt: string;
  pending?: boolean;
  error?: string;
  summary: string | null;
  note: string | null;
  sources: AskSourceView[];
}

const SEARCH_QUERY = `
  query Search($query: String!, $tags: [String!], $typeCodes: [String!], $entityIds: [ID!], $documentIds: [ID!]) {
    searchDocuments(query: $query, tags: $tags, typeCodes: $typeCodes, entityIds: $entityIds, documentIds: $documentIds, first: 12) {
      note
      hits { chunkId documentId documentTitle sectionHeading parentHeading text summary charStart page clause }
    }
  }
`;

interface SearchHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  sectionHeading: string | null;
  parentHeading: string | null;
  text: string;
  summary: string | null;
  charStart: number;
  page: number | null;
  clause: string | null;
}

/** The ask API and search take at most 40 documents in a filter. */
const MAX_IDS = 40;
const NO_SUMMARY = 'The passages are shown without a summary:';

/** Questions worth asking of the types held, so the empty thread is not blank. */
const SUGGESTED: Array<{ match: RegExp; questions: string[] }> = [
  { match: /CREDIT|LOAN|FACILIT/, questions: ['What are the financial covenants and their levels?', 'What is the applicable margin and how does it step down?'] },
  { match: /NAV|STATEMENT/, questions: ['What was NAV at the latest period end, and how did it move from the prior quarter?', 'What management fee was charged in the latest period?'] },
  { match: /PARTNERSHIP|LPA|FUND_DOC/, questions: ['What is the management fee and how is it calculated?', 'How is carried interest split between the general partner and investors?'] },
  { match: /COMPLIANCE|CERTIFICATE/, questions: ['Did the borrower certify compliance with every covenant last quarter?'] },
  { match: /FINANCIAL/, questions: ['What were revenue and EBITDA in the latest quarter?'] },
];

function suggestions(documents: readonly DocumentRow[]): string[] {
  const codes = [...new Set(documents.map((document) => document.typeCode.toUpperCase()))];
  const out: string[] = [];
  for (const rule of SUGGESTED) if (codes.some((code) => rule.match.test(code))) out.push(...rule.questions);
  if (out.length < 3) out.push('Which documents set out notice addresses and contacts?');
  return [...new Set(out)].slice(0, 5);
}

export function askScopeLabel(scope: AskScope): string {
  if (scope.kind === 'all') return 'All documents';
  if (scope.kind === 'type') return `Type: ${scope.label}`;
  if (scope.kind === 'record') return `Record: ${scope.label}`;
  return scope.label;
}

function scopeKey(scope: AskScope): string {
  if (scope.kind === 'all') return 'all';
  if (scope.kind === 'type') return `type:${scope.code}`;
  if (scope.kind === 'record') return `record:${scope.entityId}`;
  return 'documents';
}

function sourcesFromAnswer(answer: DocumentAnswer): AskSourceView[] {
  return answer.sections.filter((section) => section.passages.length > 0).map((section, index) => ({
    n: index + 1,
    documentId: section.documentId,
    documentTitle: section.documentTitle,
    section: section.parentHeading ? `${section.parentHeading} › ${section.heading}` : section.heading,
    page: section.passages[0].page,
    quote: section.passages[0].text,
    charStart: section.passages[0].charStart,
    passages: section.passages.map((passage) => ({ text: passage.text, page: passage.page, clause: passage.clause, charStart: passage.charStart, summary: passage.summary })),
    more: section.more,
  }));
}

function sourcesFromHits(hits: SearchHit[]): AskSourceView[] {
  return hits.map((hit, index) => ({
    n: index + 1,
    documentId: hit.documentId,
    documentTitle: hit.documentTitle,
    section: [hit.parentHeading, hit.sectionHeading].filter(Boolean).join(' › ') || 'Front of the document',
    page: hit.page,
    quote: hit.text,
    charStart: hit.charStart,
    passages: [{ text: hit.text, page: hit.page, clause: hit.clause, charStart: hit.charStart, summary: hit.summary }],
    more: false,
  }));
}

function timeOf(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function DocumentsAsk({ documents, types, tags, scope, onScope, turns, onTurns, leftOutIds, typeName }: {
  /** The documents the user's dates let in. */
  documents: DocumentRow[];
  types: DocumentTypeRow[];
  tags: Array<{ tag: string; chunks: number }>;
  scope: AskScope;
  onScope: (scope: AskScope) => void;
  turns: AskTurnView[];
  onTurns: (next: (current: AskTurnView[]) => AskTurnView[]) => void;
  /** When the dates leave documents out: the ids of those they let in, so a question across all of them stays inside. */
  leftOutIds: string[] | null;
  typeName: (code: string) => string;
}) {
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<'answer' | 'passages'>('answer');
  const [tagsOpen, setTagsOpen] = useState(false);
  const [chosenTags, setChosenTags] = useState<string[]>([]);
  const endRef = useRef<HTMLDivElement | null>(null);
  const asking = turns.some((turn) => turn.pending);

  const typesHeld = useMemo(() => {
    const counts = new Map<string, number>();
    for (const document of documents) counts.set(document.typeCode, (counts.get(document.typeCode) || 0) + 1);
    return [...counts.entries()].map(([code, count]) => ({ code, count, label: typeName(code) })).sort((a, b) => a.label.localeCompare(b.label));
  }, [documents, typeName]);
  const records = useMemo(() => {
    const out = new Map<string, { label: string; count: number }>();
    for (const document of documents) for (const entity of document.entities) {
      const row = out.get(entity.entityId) || { label: entity.entityName, count: 0 };
      row.count += 1;
      out.set(entity.entityId, row);
    }
    return [...out.entries()].map(([entityId, row]) => ({ entityId, ...row })).sort((a, b) => a.label.localeCompare(b.label));
  }, [documents]);

  // The documents a question in this scope reads, for the count beside the scope.
  const inScope = useMemo(() => {
    if (scope.kind === 'all') return documents;
    if (scope.kind === 'type') return documents.filter((document) => document.typeCode === scope.code);
    if (scope.kind === 'record') return documents.filter((document) => document.entities.some((entity) => entity.entityId === scope.entityId));
    const ids = new Set(scope.documentIds);
    return documents.filter((document) => ids.has(document.id));
  }, [documents, scope]);

  const filterTags = useMemo(() => {
    const withPrefix = (prefix: string) => tags.filter((row) => row.tag.startsWith(prefix));
    return [...withPrefix('topic:'), ...tags.filter((row) => !row.tag.includes(':')), ...withPrefix('kind:'), ...withPrefix('section:').slice(0, 16)];
  }, [tags]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [turns.length]);

  const filters = () => {
    const base: { typeCodes?: string[]; entityIds?: string[]; documentIds?: string[]; tags?: string[] } = {};
    if (chosenTags.length > 0) base.tags = chosenTags;
    if (scope.kind === 'type') base.typeCodes = [scope.code];
    if (scope.kind === 'record') base.entityIds = [scope.entityId];
    if (scope.kind === 'documents') base.documentIds = scope.documentIds.slice(0, MAX_IDS);
    // Across every document, while the dates leave some out: ask only of those they let in.
    if (scope.kind === 'all' && leftOutIds && leftOutIds.length <= MAX_IDS) base.documentIds = leftOutIds;
    return base;
  };

  const ask = async (text: string, how: 'answer' | 'passages' = mode) => {
    const asked = text.trim();
    if (!asked || asking) return;
    const id = `${Date.now()}`;
    const scopeLabel = askScopeLabel(scope) + (chosenTags.length ? ` · tagged ${chosenTags.map(tagLabel).join(', ')}` : '');
    onTurns((current) => [...current, { id, question: asked, scopeLabel, mode: how, askedAt: new Date().toISOString(), pending: true, summary: null, note: null, sources: [] }]);
    setQuestion('');
    const finish = (patch: Partial<AskTurnView>) => onTurns((current) => current.map((turn) => (turn.id === id ? { ...turn, ...patch, pending: false } : turn)));
    const filter = filters();
    if (how === 'answer') {
      const response = await askDocuments({ query: asked, ...filter });
      if (response.error || !response.answer) return finish({ error: response.error || 'The question could not be answered.' });
      return finish({ summary: response.answer.summary, note: response.answer.note, sources: sourcesFromAnswer(response.answer) });
    }
    const response = await graphqlQuery<{ searchDocuments: { note: string | null; hits: SearchHit[] } }, Record<string, unknown>>(
      SEARCH_QUERY,
      { query: asked, tags: filter.tags ?? null, typeCodes: filter.typeCodes ?? null, entityIds: filter.entityIds ?? null, documentIds: filter.documentIds ?? null },
      'network-only',
    );
    if (response.error || !response.data) return finish({ error: response.error?.message || 'The search could not be run.' });
    return finish({ note: response.data.searchDocuments.note, sources: sourcesFromHits(response.data.searchDocuments.hits) });
  };

  const scopeValue = scopeKey(scope);
  const chooseScope = (value: string) => {
    if (value === 'all') return onScope({ kind: 'all' });
    if (value.startsWith('type:')) {
      const code = value.slice(5);
      return onScope({ kind: 'type', code, label: typeName(code) });
    }
    if (value.startsWith('record:')) {
      const entityId = value.slice(7);
      return onScope({ kind: 'record', entityId, label: records.find((row) => row.entityId === entityId)?.label || 'Record' });
    }
    return undefined;
  };

  return (
    <div className="dw-ask">
      <div className="dw-scope">
        <label>
          <span>Asking across</span>
          <select className="text-input" value={scopeValue} onChange={(event) => chooseScope(event.target.value)}>
            <option value="all">All documents</option>
            {scope.kind === 'documents' && <option value="documents">{scope.label}</option>}
            {typesHeld.length > 0 && (
              <optgroup label="Document type">
                {typesHeld.map((row) => <option key={row.code} value={`type:${row.code}`}>{row.label} ({row.count})</option>)}
              </optgroup>
            )}
            {records.length > 0 && (
              <optgroup label="Record">
                {records.map((row) => <option key={row.entityId} value={`record:${row.entityId}`}>{row.label} ({row.count})</option>)}
              </optgroup>
            )}
          </select>
        </label>
        <span className="dw-meta">
          <Derived name="Documents in scope" how={() => ({
            title: 'Documents in scope',
            value: String(inScope.length),
            formula: 'The documents a question here is asked across: the scope chosen, within what your As Of and Known dates let in.',
            rows: inScope.slice(0, 40).map((document) => ({ label: document.title, sub: document.typeName, value: document.status === 'READY' ? 'Ready' : codeWords(document.status) })),
            more: Math.max(0, inScope.length - 40),
          })}>
            {inScope.length} {inScope.length === 1 ? 'document' : 'documents'}
          </Derived>
          {scope.kind === 'documents' && scope.documentIds.length > MAX_IDS ? `; the first ${MAX_IDS} are asked` : ''}
          {scope.kind === 'all' && leftOutIds && leftOutIds.length > MAX_IDS ? '; your dates are not applied to a question across this many' : ''}
        </span>
        <button type="button" className={`btn btn-sm${tagsOpen || chosenTags.length ? ' dw-on' : ''}`} aria-expanded={tagsOpen} onClick={() => setTagsOpen(!tagsOpen)}>
          Narrow by tag{chosenTags.length ? ` (${chosenTags.length})` : ''}
        </button>
        {turns.length > 0 && <button type="button" className="btn btn-sm dw-push" onClick={() => onTurns(() => [])}>Clear the conversation</button>}
      </div>
      {tagsOpen && (
        <div className="dw-tags" role="group" aria-label="Only passages tagged">
          <span className="dw-meta">Only passages tagged</span>
          {filterTags.map((row) => {
            const on = chosenTags.includes(row.tag);
            return (
              <button key={row.tag} type="button" className={`dw-tag${on ? ' on' : ''}`} aria-pressed={on} title={`${row.chunks} passages`}
                onClick={() => setChosenTags(on ? chosenTags.filter((tag) => tag !== row.tag) : [...chosenTags, row.tag])}>
                {tagLabel(row.tag)}
              </button>
            );
          })}
          {chosenTags.length > 0 && <button type="button" className="dw-linkbtn" onClick={() => setChosenTags([])}>Clear tags</button>}
        </div>
      )}

      <div className="dw-thread" aria-live="polite">
        {turns.length === 0 && (
          <div className="dw-welcome">
            <h2>Ask the documents</h2>
            <p>Each answer is a short summary with the passages it rests on, quoted in the document&rsquo;s own words with the page they are on. Choose a source to open the document at that spot.</p>
            <div className="dw-suggest">
              {suggestions(inScope.length ? inScope : documents).map((text) => (
                <button key={text} type="button" onClick={() => ask(text)}>{text}</button>
              ))}
            </div>
          </div>
        )}
        {turns.map((turn) => <Turn key={turn.id} turn={turn} onAgain={() => ask(turn.question, turn.mode)} onRemove={() => onTurns((current) => current.filter((row) => row.id !== turn.id))} />)}
        <div ref={endRef} />
      </div>

      <form className="dw-composer" onSubmit={(event) => { event.preventDefault(); ask(question); }}>
        <textarea
          className="text-input"
          rows={2}
          value={question}
          aria-label="Your question"
          placeholder={mode === 'answer' ? 'Ask a question, such as: what are the financial covenants?' : 'Words or a question to find passages for'}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              ask(question);
            }
          }}
        />
        <div className="dw-composerbar">
          <div className="dw-seg" role="group" aria-label="What to give back">
            <button type="button" className={mode === 'answer' ? 'on' : ''} aria-pressed={mode === 'answer'} onClick={() => setMode('answer')}>Answer with sources</button>
            <button type="button" className={mode === 'passages' ? 'on' : ''} aria-pressed={mode === 'passages'} onClick={() => setMode('passages')}>Passages only</button>
          </div>
          <span className="dw-meta">Enter to ask, Shift+Enter for a new line</span>
          <button type="submit" className="btn btn-primary" disabled={asking || !question.trim()}>{asking ? 'Reading…' : 'Ask'}</button>
        </div>
      </form>
    </div>
  );
}

function Turn({ turn, onAgain, onRemove }: { turn: AskTurnView; onAgain: () => void; onRemove: () => void }) {
  const [copied, setCopied] = useState(false);
  const failedSummary = turn.note?.startsWith(NO_SUMMARY) ? turn.note.slice(NO_SUMMARY.length).trim() : null;
  const copy = async () => {
    const text = [turn.summary || '', ...turn.sources.map((source) => `[${source.n}] ${source.documentTitle}, ${source.section}${source.page ? `, page ${source.page}` : ''}`)].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* not allowed */ }
  };

  return (
    <article className="dw-turn">
      <div className="dw-q">
        <span className="dw-who">You</span>
        <p>{turn.question}</p>
        <small>{turn.scopeLabel} · {turn.mode === 'answer' ? 'answer with sources' : 'passages only'} · {timeOf(turn.askedAt)}</small>
      </div>
      <div className="dw-a">
        <div className="dw-ahead">
          <span className="dw-badge">{turn.mode === 'answer' ? 'Answer' : 'Passages'}</span>
          {!turn.pending && (
            <span className="dw-turnactions">
              {turn.summary && <button type="button" className="dw-linkbtn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>}
              <button type="button" className="dw-linkbtn" onClick={onAgain}>Ask again</button>
              <button type="button" className="dw-linkbtn" onClick={onRemove}>Remove</button>
            </span>
          )}
        </div>
        {turn.pending && <p className="dw-reading">Reading the documents…</p>}
        {turn.error && <p className="dw-alert">{turn.error}</p>}
        {!turn.pending && !turn.error && (
          <>
            {turn.summary && (
              <p className="dw-summary">
                <Derived name="Answer" how={() => ({
                  title: 'Answer',
                  formula: 'A model searched the documents in scope, read the sections it needed and wrote this summary. It is not the document: quote the sources below, which are the document’s own words.',
                  rows: turn.sources.map((source) => ({ label: `[${source.n}] ${source.documentTitle}`, sub: source.section, value: source.page ? `page ${source.page}` : '' })),
                })}>{turn.summary}</Derived>
              </p>
            )}
            {turn.mode === 'answer' && !turn.summary && turn.sources.length > 0 && (
              <p className="dw-warn">
                No summary could be written this time. The sources below are what search found for the question.
                {failedSummary && <details><summary>Why</summary><span className="dw-meta">{failedSummary}</span></details>}
              </p>
            )}
            {turn.sources.length === 0 && <p className="dw-warn">Nothing in the documents in scope answered that. Try other words, or ask across all documents.</p>}
            {turn.note && !failedSummary && <p className="dw-meta">{turn.note}</p>}
            {turn.sources.length > 0 && (
              <>
                <h4 className="dw-srchead">Sources</h4>
                <ol className="dw-sources">
                  {turn.sources.map((source) => <Source key={`${source.n}:${source.charStart}`} source={source} />)}
                </ol>
              </>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function Source({ source }: { source: AskSourceView }) {
  const [full, setFull] = useState(false);
  const long = source.passages.length > 1 || source.quote.length > 420;
  const where = (page: number | null, clause: string | null = null) => [clause, page ? `page ${page}` : null].filter(Boolean).join(' · ');
  return (
    <li className="dw-source">
      <span className="dw-n"><Derived name={`Source ${source.n}`} how={() => ({ title: `Source ${source.n}`, formula: 'Sources are numbered in the order the answer says to open them: the section the answer rests on most comes first.', rows: [{ label: 'Document', value: source.documentTitle }, { label: 'Section', value: source.section }, { label: 'Page', value: source.page ? String(source.page) : 'Not paged' }] })}>{source.n}</Derived></span>
      <div className="dw-srcbody">
        <div className="dw-srctitle">
          <Link href={`/documents/${source.documentId}?at=${source.charStart}`}>{source.documentTitle}</Link>
          <span className="dw-meta">
            <Derived name={`Where source ${source.n} sits`} how={() => ({
              title: `Source ${source.n}`,
              formula: 'Where the passage sits in the document: the headings above it, read from the document, and the page it is on in the file.',
              rows: [
                { label: 'Document', value: source.documentTitle },
                { label: 'Section', value: source.section },
                { label: 'Page', value: source.page ? String(source.page) : 'Not paged' },
                { label: 'Passages quoted', value: String(source.passages.length) },
              ],
            })}>
              {source.section}{source.page ? ` · page ${source.page}` : ''}
            </Derived>
          </span>
        </div>
        {(full ? source.passages : source.passages.slice(0, 1)).map((passage, index) => (
          <blockquote key={`${passage.charStart}:${index}`} className={`dw-quote${!full && long ? ' cut' : ''}`}>
            {index > 0 && where(passage.page, passage.clause) && <small>{where(passage.page, passage.clause)}</small>}
            {passage.text}
            {passage.summary && <small>Described as (not the document&rsquo;s words): {passage.summary}</small>}
          </blockquote>
        ))}
        <div className="dw-srcactions">
          <Link href={`/documents/${source.documentId}?at=${source.charStart}`}>Open at {source.page ? `page ${source.page}` : 'this passage'}</Link>
          {long && <button type="button" className="dw-linkbtn" onClick={() => setFull(!full)}>{full ? 'Show less' : source.passages.length > 1 ? `Show all ${source.passages.length} passages` : 'Show the whole passage'}</button>}
          {full && source.more && <span className="dw-meta">The section continues after these passages.</span>}
        </div>
      </div>
    </li>
  );
}

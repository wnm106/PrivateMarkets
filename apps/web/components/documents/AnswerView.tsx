'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Derived } from '@/components/detail/DerivedValue';

/**
 * A question's answer: the question, the summary, then the sections it rests on as numbered sources.
 * The source text is the document's own words.
 */

export interface AnswerPassage {
  chunkId: string;
  text: string;
  charStart: number;
  page: number | null;
  clause: string | null;
  summary: string | null;
}

export interface AnswerSection {
  documentId: string;
  documentTitle: string;
  sectionId: string | null;
  heading: string;
  parentHeading: string | null;
  passages: AnswerPassage[];
  more: boolean;
}

export interface DocumentAnswer {
  summary: string | null;
  note: string | null;
  sections: AnswerSection[];
}

export async function askDocuments(input: {
  query: string;
  documentIds?: string[];
  entityIds?: string[];
  typeCodes?: string[];
  tags?: string[];
}): Promise<{ answer?: DocumentAnswer; error?: string }> {
  try {
    const response = await fetch('/api/documents/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { error: typeof body.error === 'string' ? body.error : 'The question could not be answered.' };
    return { answer: body as DocumentAnswer };
  } catch {
    return { error: 'The question could not be sent. Check the connection and try again.' };
  }
}

function place(section: AnswerSection): string {
  return section.parentHeading ? `${section.parentHeading} › ${section.heading}` : section.heading;
}

/** The section ids an answer cites, numbered as the answer shows them. */
export function citedSections(answer: DocumentAnswer | null): Map<string, number> {
  const cited = new Map<string, number>();
  answer?.sections.forEach((section, index) => {
    if (section.sectionId && !cited.has(section.sectionId)) cited.set(section.sectionId, index + 1);
  });
  return cited;
}

const where = (page: number | null, clause: string | null = null) => [clause, page ? `page ${page}` : null].filter(Boolean).join(' · ');

/**
 * Shown as a question and answer, the same way as Documents > Ask: the question in a bubble,
 * the answer in a card, and the sections it rests on as numbered sources inside that card,
 * so none of it reads as the document's own section list.
 */
export function AnswerView({
  query,
  answer,
  showTitle = false,
  onOpen,
  href,
  actions,
}: {
  query: string;
  answer: DocumentAnswer;
  /** Show which document a section comes from. Used when the question covers more than one. */
  showTitle?: boolean;
  /** Kept for callers; the answer card always names itself. */
  titled?: boolean;
  onOpen?: (charStart: number) => void;
  href?: (documentId: string, charStart: number) => string;
  /** Controls for the answer card's head, such as going back to the passages. */
  actions?: ReactNode;
}) {
  const open = (section: AnswerSection) => {
    const passage = section.passages[0];
    if (!passage) return null;
    const label = `Show in the document${passage.page ? ` at page ${passage.page}` : ''}`;
    if (onOpen) return <button type="button" className="dw-linkbtn" onClick={() => onOpen(passage.charStart)}>{label}</button>;
    if (href) return <Link href={href(section.documentId, passage.charStart)}>{label}</Link>;
    return null;
  };
  const sources = answer.sections.map((section, index) => ({ section, n: index + 1, place: place(section), page: section.passages[0]?.page ?? null }));
  const badge = answer.summary ? 'Answer' : answer.sections.length === 0 ? 'No answer' : 'Passages found';

  return (
    <article className="dw-turn">
      <div className="dw-q">
        <span className="dw-who">You asked</span>
        <p>{query}</p>
      </div>
      <div className="dw-a">
        <div className="dw-ahead">
          <span className="dw-badge">{badge}</span>
          {actions && <span className="dw-turnactions">{actions}</span>}
        </div>
        {answer.summary && (
          <p className="dw-summary">
            <Derived name="Answer" how={() => ({
              title: 'Answer',
              formula: 'A model searched the document, read the sections it needed and wrote this summary. It is not the document: quote the sources below, which are the document’s own words.',
              rows: sources.map((source) => ({ label: `[${source.n}] ${showTitle ? source.section.documentTitle : source.place}`, sub: showTitle ? source.place : undefined, value: source.page ? `page ${source.page}` : '' })),
            })}>{answer.summary}</Derived>
          </p>
        )}
        {!answer.summary && answer.sections.length > 0 && (
          <p className="dw-warn">No summary was written this time. The sources below are what search found for the question.</p>
        )}
        {answer.sections.length === 0 && <p className="dw-warn">Nothing in the text answered that. Try other words.</p>}
        {answer.note && <p className="dw-meta">{answer.note}</p>}
        {sources.length > 0 && (
          <>
            <h4 className="dw-srchead">Sources</h4>
            <ol className="dw-sources">
              {sources.map(({ section, n, place: at, page }) => (
                <li key={`${section.documentId}:${section.sectionId || 'front'}`} className="dw-source">
                  <span className="dw-n">
                    <Derived name={`Source ${n}`} how={() => ({
                      title: `Source ${n}`,
                      formula: 'Sources are numbered in the order the answer rests on them: the section it uses most comes first.',
                      rows: [{ label: 'Document', value: section.documentTitle }, { label: 'Section', value: at }, { label: 'Page', value: page ? String(page) : 'Not paged' }],
                    })}>{n}</Derived>
                  </span>
                  <div className="dw-srcbody">
                    <div className="dw-srctitle">
                      <span className="dw-srcname">{at}</span>
                      <span className="dw-meta">
                        <Derived name={`Where source ${n} sits`} how={() => ({
                          title: `Source ${n}`,
                          formula: 'Where the passage sits: the headings above it, read from the document, and the page it is on in the file.',
                          rows: [
                            { label: 'Document', value: section.documentTitle },
                            { label: 'Section', value: at },
                            { label: 'Page', value: page ? String(page) : 'Not paged' },
                            { label: 'Passages quoted', value: String(section.passages.length) },
                          ],
                        })}>
                          {[showTitle ? section.documentTitle : null, page ? `page ${page}` : null].filter(Boolean).join(' · ') || 'Not paged'}
                        </Derived>
                      </span>
                    </div>
                    {section.passages.map((passage, index) => (
                      <blockquote key={passage.chunkId} className="dw-quote">
                        {(passage.clause || (index > 0 && passage.page !== page)) && where(passage.page, passage.clause) && <small>{where(passage.page, passage.clause)}</small>}
                        {passage.text}
                        {passage.summary && <small>Described as (not the document&rsquo;s words): {passage.summary}</small>}
                      </blockquote>
                    ))}
                    <div className="dw-srcactions">
                      {open(section)}
                      {section.more && <span className="dw-meta">The section continues after these passages.</span>}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </article>
  );
}

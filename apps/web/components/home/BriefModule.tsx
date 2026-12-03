'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BRIEF_STATUS_LABEL, parseBrief, topicKey, topicSections, type BriefDoc, type BriefTopic } from '@tapestrai/graphql/src/lib/brief-format';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { relativeTime } from '@/lib/home';
import { markdownToHtml } from '@/lib/markdown';
import { BriefSkeleton } from './HomeSkeletons';

/**
 * The morning brief, at the top of the home page.
 *
 * The analyst's overview leads. Each topic is a card: what it is, its status,
 * the line that matters and a few key points. A card opens the topic's fuller
 * read in place, top down: the fund first, then a tab for each level of the
 * drill-in (issuers, positions, limits). The open topic and level are in the URL
 * (?brief=<topic>&level=<level>), so they can be shared and survive a reload.
 */

export interface Brief {
  available: boolean;
  enabled: boolean;
  preset: string;
  nextDeliveryAt: string | null;
  conversationId: string | null;
  content: string | null;
  deliveredAt: string | null;
  followCount: number;
}

const BRIEF_QUERY = `query { homeBrief { available enabled preset nextDeliveryAt conversationId content deliveredAt followCount } }`;
const DELIVER_NOW = `mutation { deliverAssistantBrief { success errors { message } } }`;
/** How long to wait for the worker to write a requested brief before saying it is late. */
const WRITE_WAIT_MS = 6 * 60_000;
const POLL_MS = 8_000;
/**
 * The sweep that queues a due brief runs every 15 minutes and moves the next
 * delivery forward when it does. A delivery time well past that means no
 * worker is running the sweep.
 */
const LATE_AFTER_MS = 30 * 60_000;

export function deliveryIsLate(nextDeliveryAt: string, now = Date.now()): boolean {
  const due = Date.parse(nextDeliveryAt);
  return Number.isFinite(due) && now - due > LATE_AFTER_MS;
}

export const BRIEF_PARAM = 'brief';
export const LEVEL_PARAM = 'level';

export function useBrief(): {
  brief: Brief | null;
  doc: BriefDoc | null;
  problem: string | null;
  writing: boolean;
  writeProblem: string | null;
  writeNow: () => Promise<void>;
} {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeProblem, setWriteProblem] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<Brief | null> => {
    const result = await graphqlQuery<{ homeBrief: Brief }>(BRIEF_QUERY, {}, 'network-only');
    if (result.data?.homeBrief) {
      setBrief(result.data.homeBrief);
      setProblem(null);
      return result.data.homeBrief;
    }
    setProblem(result.error?.message || 'Your brief could not be loaded.');
    return null;
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  const writeNow = useCallback(async () => {
    setWriteProblem(null);
    const before = brief?.deliveredAt || null;
    const result = await graphqlMutation<{ deliverAssistantBrief: { success: boolean; errors: Array<{ message: string }> } }>(DELIVER_NOW, {});
    const reply = result.data?.deliverAssistantBrief;
    if (!reply?.success) {
      setWriteProblem(reply?.errors?.[0]?.message || result.error?.message || 'A new brief could not be requested.');
      return;
    }
    setWriting(true);
    const started = Date.now();
    const poll = async () => {
      const latest = await load();
      if (latest?.deliveredAt && latest.deliveredAt !== before) {
        setWriting(false);
        return;
      }
      if (Date.now() - started > WRITE_WAIT_MS) {
        setWriting(false);
        setWriteProblem('The brief is taking longer than usual. It will appear here when the worker finishes it.');
        return;
      }
      timer.current = setTimeout(poll, POLL_MS);
    };
    timer.current = setTimeout(poll, POLL_MS);
  }, [brief?.deliveredAt, load]);

  const doc = useMemo(() => (brief?.content ? parseBrief(brief.content) : null), [brief?.content]);
  return { brief, doc, problem, writing, writeProblem, writeNow };
}

function Markdown({ text, className }: { text: string; className?: string }) {
  // The renderer knows three heading levels. Deeper ones are shown as the third.
  const html = useMemo(() => markdownToHtml(text.replace(/^#{4,}\s/gm, '### ')), [text]);
  return <div className={`markdown-content${className ? ` ${className}` : ''}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** A topic's drill-in: one tab per level, top down, when it has more than one; otherwise the read as it is. */
function TopicDrill({ detail, openLevel, onOpenLevel }: { detail: string; openLevel: string | null; onOpenLevel: (level: string | null) => void }) {
  const { intro, sections } = useMemo(() => topicSections(detail), [detail]);
  if (!detail) return <p className="home-muted">No fuller read for this topic today.</p>;
  if (sections.length < 2) return <Markdown text={detail} className="hx-brief-body" />;
  const active = sections.find((section) => topicKey(section.title) === openLevel) ?? sections[0];
  return (
    <div className="hx-brief-drill">
      {intro && <Markdown text={intro} className="hx-brief-body" />}
      <div className="hx-brief-levels" role="tablist" aria-label="Levels of the drill-in">
        {sections.map((section) => (
          <button
            key={section.title}
            type="button"
            role="tab"
            aria-selected={section === active}
            className={`hx-brief-level${section === active ? ' is-on' : ''}`}
            onClick={() => onOpenLevel(section === sections[0] ? null : topicKey(section.title))}
          >
            {section.title}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={active.title}>
        <Markdown text={active.body} className="hx-brief-body" />
      </div>
    </div>
  );
}

const STATUS_TONE: Record<BriefTopic['status'], string> = { ACTION: 'critical', WATCH: 'fix', ON_TRACK: 'ok', QUIET: 'quiet' };

function StatusTag({ status }: { status: BriefTopic['status'] }) {
  return <span className={`hx-brief-status tone-${STATUS_TONE[status]}`}>{BRIEF_STATUS_LABEL[status]}</span>;
}

/** The brief as one line per topic, as the page shows it, for the assistant. */
export function briefPageData(brief: Brief | null, doc: BriefDoc | null, openKey: string | null, openLevel: string | null = null) {
  if (!brief) return null;
  return {
    deliveredAt: brief.deliveredAt,
    writtenFor: doc?.lens || null,
    overview: doc?.overview || null,
    openTopic: openKey,
    openLevel,
    topics: (doc?.topics || []).map((topic) => ({
      topic: topic.title,
      kind: topic.kind,
      status: BRIEF_STATUS_LABEL[topic.status],
      headline: topic.headline,
      keyPoints: topic.points,
      levels: topicSections(topic.detail).sections.map((section) => ({ level: section.title, summary: section.body.split('\n')[0].slice(0, 300) })),
    })),
  };
}

export function BriefModule({
  brief,
  doc,
  problem,
  writing,
  writeProblem,
  onWriteNow,
  openKey,
  onOpen,
  openLevel = null,
  onOpenLevel = () => {},
}: {
  brief: Brief | null;
  doc: BriefDoc | null;
  problem: string | null;
  writing: boolean;
  writeProblem: string | null;
  onWriteNow: () => void;
  openKey: string | null;
  onOpen: (key: string | null) => void;
  openLevel?: string | null;
  onOpenLevel?: (level: string | null) => void;
}) {
  if (problem) return <div className="home-empty">{problem}</div>;
  if (!brief) return <BriefSkeleton />;
  if (!brief.available) return <div className="home-empty">Choose one client to see your brief.</div>;

  if (!brief.enabled && !brief.content) {
    return (
      <div className="home-cta">
        <p>Your analyst reads the funds, deals and feeds you follow and catches you up each morning, topic by topic.</p>
        <Link href="/assistant" className="btn btn-sm btn-primary">Set up your brief</Link>
      </div>
    );
  }

  const topics = doc?.topics || [];
  const index = openKey ? topics.findIndex((topic) => topicKey(topic.title) === openKey) : -1;
  const open = index >= 0 ? topics[index] : null;

  const meta = (
    <div className="hx-brief-meta">
      <span>
        {brief.deliveredAt ? <>Written {relativeTime(brief.deliveredAt)}</> : 'No brief yet'}
        {brief.enabled && brief.nextDeliveryAt && (
          deliveryIsLate(brief.nextDeliveryAt)
            ? <> · <span className="hx-brief-late">next brief is late (due {relativeTime(brief.nextDeliveryAt)}); the job runner may be stopped</span></>
            : <> · next {relativeTime(brief.nextDeliveryAt)}</>
        )}
        {!brief.enabled && <> · paused</>}
        {' · '}
        {topics.length > 0 ? `${topics.length} topic${topics.length === 1 ? '' : 's'}` : `${brief.followCount} followed`}
      </span>
      <span className="hx-brief-actions">
        {brief.followCount > 0 && (
          <button type="button" className="home-link-button" onClick={onWriteNow} disabled={writing}>
            {writing ? 'Your analyst is writing…' : 'Write a fresh brief'}
          </button>
        )}
      </span>
    </div>
  );

  if (open) {
    const previous = index > 0 ? topics[index - 1] : null;
    const next = index < topics.length - 1 ? topics[index + 1] : null;
    return (
      <div className="hx-brief">
        <nav className="hx-brief-crumbs" aria-label="Brief topics">
          <button type="button" className="home-link-button" onClick={() => onOpen(null)}>← All topics</button>
          <span className="hx-brief-pager">
            {previous && (
              <button type="button" className="home-link-button" onClick={() => onOpen(topicKey(previous.title))}>← {previous.title}</button>
            )}
            {next && (
              <button type="button" className="home-link-button" onClick={() => onOpen(topicKey(next.title))}>{next.title} →</button>
            )}
          </span>
        </nav>
        <article className={`hx-brief-detail tone-${STATUS_TONE[open.status]}`} aria-label={open.title}>
          <header>
            <p className="hx-brief-kind">
              {open.kind} <StatusTag status={open.status} />
            </p>
            <h3>{open.title}</h3>
            {open.headline && <p className="hx-brief-headline">{open.headline}</p>}
          </header>
          {open.points.length > 0 && (
            <ul className="hx-brief-points">
              {open.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          )}
          <TopicDrill detail={open.detail} openLevel={openLevel} onOpenLevel={onOpenLevel} />
          {open.href && (
            <Link href={open.href} className="btn btn-sm hx-brief-open">
              Open {open.title} <span aria-hidden>→</span>
            </Link>
          )}
        </article>
        {meta}
      </div>
    );
  }

  return (
    <div className="hx-brief">
      {writeProblem && <p className="home-warn">{writeProblem}</p>}
      {!brief.content ? (
        <div className="home-empty">
          {brief.followCount > 0 ? 'No brief yet. Write one now, or wait for the next morning delivery.' : 'Follow a fund, a deal or a feed to get a brief.'}
        </div>
      ) : (
        <>
          {doc?.lens && (
            <p className="hx-brief-lens">
              {doc.lens} <Link href="/assistant">Change who it is for</Link>
            </p>
          )}
          {doc?.overview && <Markdown text={doc.overview} className="hx-brief-overview" />}
          {topics.length > 0 && (
            <ul className="hx-brief-cards">
              {topics.map((topic) => (
                <li key={topic.title}>
                  <button
                    type="button"
                    className={`hx-brief-card tone-${STATUS_TONE[topic.status]}`}
                    onClick={() => onOpen(topicKey(topic.title))}
                    aria-label={`${topic.title}: ${BRIEF_STATUS_LABEL[topic.status]}. Read the full summary.`}
                  >
                    <span className="hx-brief-kind">
                      {topic.kind} <StatusTag status={topic.status} />
                    </span>
                    <span className="hx-brief-title">{topic.title}</span>
                    {topic.headline && <span className="hx-brief-headline">{topic.headline}</span>}
                    {topic.points.length > 0 && (
                      <span className="hx-brief-card-points">
                        {topic.points.slice(0, 3).map((point) => (
                          <span key={point}>{point}</span>
                        ))}
                      </span>
                    )}
                    <span className="hx-brief-more">Read the full summary <span aria-hidden>→</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {meta}
    </div>
  );
}

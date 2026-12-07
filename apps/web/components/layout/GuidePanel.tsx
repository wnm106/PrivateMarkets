'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { BASICS_GUIDE, guideForPath, type GuideTask, type PageGuide } from '@tapestrai/graphql/src/lib/app-guide';
import { subscribeViewContext } from '@/lib/view-context';
import { useTemporalStore } from '@/lib/store';
import '@/lib/app-guides';
import { GetHelpDialog } from '@/components/support/GetHelpDialog';

interface PublishedTab {
  label: string;
  purpose: string;
  howToRead?: string;
}

/** The tabs the page publishes to the assistant: the same purpose and howToRead it reads. */
function publishedTabs(pageData: Record<string, unknown> | null): PublishedTab[] {
  const tabs = pageData?.tabs;
  if (!tabs || typeof tabs !== 'object') return [];
  return Object.values(tabs as Record<string, PublishedTab>).filter((tab) => tab && typeof tab.label === 'string' && typeof tab.purpose === 'string');
}

function TaskItem({ task, onAsk }: { task: GuideTask; onAsk: (text: string) => void }) {
  return (
    <details className="guide-task">
      <summary>{task.title}</summary>
      <ol className="guide-steps">
        {task.steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
      <button type="button" className="guide-ask" onClick={() => onAsk(`How do I ${task.title.charAt(0).toLowerCase()}${task.title.slice(1)}?`)}>
        Ask the assistant about this
      </button>
    </details>
  );
}

function GuideTerms({ guide }: { guide: PageGuide }) {
  if (!guide.terms?.length) return null;
  return (
    <dl className="guide-terms">
      {guide.terms.map((term) => (
        <div key={term.term}>
          <dt>{term.term}</dt>
          <dd>{term.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The training guide for the page on screen. It shows the same words the assistant reads
 * (packages/graphql/src/lib/app-guide.ts and each tab's published purpose), so asking the
 * assistant from here gets an answer that matches what the panel says.
 */
export function GuideButton() {
  const pathname = usePathname() || '/';
  const askAssistant = useTemporalStore((state) => state.askAssistant);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [tabs, setTabs] = useState<PublishedTab[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const guide = guideForPath(pathname);

  useEffect(() => subscribeViewContext((next) => setTabs(publishedTabs(next.pageData))), []);
  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    const onClick = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const ask = (text: string) => {
    setOpen(false);
    askAssistant(text);
  };
  const title = guide?.title ?? 'This page';

  return (
    <div className="tasks-anchor" ref={box}>
      <button
        type="button"
        className={`tasks-launcher is-icon${open ? ' active' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Guide to this page"
        title="Guide to this page"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="12" r="10" />
          <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
          <path d="M12 17h.01" />
        </svg>
      </button>

      {open && (
        <div className="tasks-panel guide-panel" role="dialog" aria-label={`Guide: ${title}`}>
          <div className="tasks-panel-head">
            <span className="tasks-panel-title">Guide: {title}</span>
          </div>
          <div className="guide-body">
            <section className="guide-section">
              <h3>On this page</h3>
              <p className="guide-summary">{guide?.summary ?? 'No guide is written for this page yet. The assistant can still explain what is on screen.'}</p>
              {tabs.length > 0 && (
                <dl className="guide-terms">
                  {tabs.map((tab) => (
                    <div key={tab.label}>
                      <dt>{tab.label}</dt>
                      <dd>
                        {tab.purpose}
                        {tab.howToRead && tab.howToRead.length <= 320 && <span className="guide-read"> {tab.howToRead}</span>}
                        {tab.howToRead && tab.howToRead.length > 320 && (
                          <details className="guide-more"><summary>How to read it</summary><p className="guide-read">{tab.howToRead}</p></details>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
            {guide && guide.tasks.length > 0 && (
              <section className="guide-section">
                <h3>How to</h3>
                {guide.tasks.map((task) => <TaskItem key={task.title} task={task} onAsk={ask} />)}
                {guide.tips?.map((tip) => <p key={tip} className="guide-tip">{tip}</p>)}
              </section>
            )}
            {guide?.terms?.length ? (
              <section className="guide-section">
                <h3>Terms</h3>
                <GuideTerms guide={guide} />
              </section>
            ) : null}
            <section className="guide-section">
              <h3>{BASICS_GUIDE.title}</h3>
              {BASICS_GUIDE.tasks.map((task) => <TaskItem key={task.title} task={task} onAsk={ask} />)}
              <details className="guide-task">
                <summary>Words the app uses</summary>
                <GuideTerms guide={BASICS_GUIDE} />
              </details>
            </section>
          </div>
          <div className="tasks-panel-foot">
            <button type="button" className="guide-ask" onClick={() => ask(`Explain this page to me: what is it for and how do I use it?`)}>
              Ask the assistant to explain this page
            </button>
            <button
              type="button"
              className="guide-ask guide-support"
              onClick={() => {
                setOpen(false);
                setAsking(true);
              }}
            >
              Ask support for help
            </button>
          </div>
        </div>
      )}
      {asking && <GetHelpDialog pathname={pathname} onClose={() => setAsking(false)} />}
    </div>
  );
}

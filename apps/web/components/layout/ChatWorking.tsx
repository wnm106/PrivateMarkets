'use client';

/**
 * What the assistant is doing, one line per step: the headline of each part of its
 * thought summary, and each tool it runs. Live while it works; folded into
 * "Worked for 12s · 3 steps" above the reply once it answers.
 */
import { useEffect, useState } from 'react';
import { thoughtLines, thoughtTail, type ChatProgressStep } from '@/lib/chat-progress';

function seconds(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m ${total % 60}s`;
}

const TOOL_NOTE: Record<string, string> = {
  error: 'did not work',
  held: 'waiting for your confirmation',
};

/** How many lines the steps show when all are open: each tool, and each thought title. */
function lineCount(steps: readonly ChatProgressStep[]): number {
  return steps.reduce((total, step) => total + (step.kind === 'tool' ? 1 : Math.max(1, thoughtLines(step.text).length)), 0);
}

/**
 * The steps, one line each. With `latestOnly`, only what the assistant is doing now:
 * the last step, and for a thought only its newest title and what it is writing.
 */
function Steps({ steps, live, latestOnly = false }: { steps: readonly ChatProgressStep[]; live: boolean; latestOnly?: boolean }) {
  const offset = latestOnly ? Math.max(0, steps.length - 1) : 0;
  return (
    <ul className="chat-steps">
      {steps.slice(offset).map((step, shownIndex) => {
        const index = offset + shownIndex;
        const last = index === steps.length - 1;
        if (step.kind === 'tool') {
          return (
            <li key={`tool-${step.id}`} className={`chat-step is-tool is-${step.state}`}>
              <span className="chat-step-mark" aria-hidden="true" />
              <span className="chat-step-text">
                {step.label}
                {TOOL_NOTE[step.state] && <span className="chat-step-note"> · {TOOL_NOTE[step.state]}</span>}
              </span>
            </li>
          );
        }
        const allLines = thoughtLines(step.text);
        const lines = latestOnly ? allLines.slice(-1) : allLines;
        const tail = live && last ? thoughtTail(step.text) : '';
        return (
          <li key={`thought-${index}`} className={`chat-step is-thought${live && last ? ' is-live' : ''}`}>
            <span className="chat-step-mark" aria-hidden="true" />
            <span className="chat-step-text">
              {lines.map((line, lineIndex) => (
                <span key={lineIndex} className="chat-step-line">{line}</span>
              ))}
              {tail && tail !== lines[lines.length - 1] && <span className="chat-step-tail">{tail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The live view while the assistant works. */
export function ChatWorking({ steps, startedAt }: { steps: readonly ChatProgressStep[]; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  // Only what it is doing now, unless the person opens every step.
  const [showAll, setShowAll] = useState(false);
  const running = steps.length === 0 || steps[steps.length - 1].kind === 'thought'
    ? 'Thinking'
    : 'Working';
  const lines = lineCount(steps);
  return (
    <div className="chat-working" role="status" aria-live="polite">
      <div className="chat-working-head">
        <span className="chat-working-pulse" aria-hidden="true" />
        {running}… <span className="chat-working-time">{seconds(now - startedAt)}</span>
        {lines > 1 && (
          <button type="button" className="chat-working-toggle" aria-expanded={showAll} onClick={() => setShowAll((open) => !open)}>
            {showAll ? 'Latest only' : `Show all ${lines} steps`}
          </button>
        )}
      </div>
      {steps.length > 0 && <Steps steps={steps} live latestOnly={!showAll} />}
    </div>
  );
}

/** The steps behind a reply, folded above it. */
export function ChatWorked({ steps, ms }: { steps: readonly ChatProgressStep[]; ms: number }) {
  if (!steps.length) return null;
  const tools = steps.filter((step) => step.kind === 'tool').length;
  const summary = `Worked for ${seconds(ms)}${tools ? ` · ${tools} step${tools === 1 ? '' : 's'}` : ''}`;
  return (
    <details className="chat-worked">
      <summary>{summary}</summary>
      <Steps steps={steps} live={false} />
    </details>
  );
}

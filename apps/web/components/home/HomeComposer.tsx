'use client';

import { useMemo, useState } from 'react';
import type { HomeSummary } from '@/lib/home';
import { useTemporalStore } from '@/lib/store';
import { COMPOSE_HINT, composeProblem, suggestions } from '@/lib/home-compose';

/**
 * One box at the top of the home page. What is typed goes to the assistant,
 * which answers in its panel from the work already under way and proposes
 * anything new for the person to confirm.
 */
export function HomeComposer({ summary }: { summary: HomeSummary | null }) {
  const askAssistant = useTemporalStore((state) => state.askAssistant);
  const [text, setText] = useState('');
  const chips = useMemo(() => suggestions(summary), [summary]);
  const problem = composeProblem(text);

  function send() {
    if (problem) return;
    askAssistant(text.trim());
    setText('');
  }

  return (
    <section className="home-composer" aria-label="Ask the assistant">
      <textarea
        className="home-composer-input"
        rows={2}
        placeholder={`Ask a question or describe what you need. For example: “${chips[0] || 'What changed this week?'}”`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          }
        }}
        aria-label="Your question or task"
      />
      <div className="home-composer-bar">
        <span className="home-composer-hint home-muted">{COMPOSE_HINT}</span>
        <button type="button" className="btn btn-primary" onClick={send} disabled={Boolean(problem)}>
          Ask →
        </button>
      </div>

      <div className="home-composer-chips">
        <span className="hx-chips-label">Try</span>
        {chips.map((chip) => (
          <button key={chip} type="button" className="home-chip" onClick={() => askAssistant(chip)}>
            {chip}
          </button>
        ))}
      </div>
    </section>
  );
}

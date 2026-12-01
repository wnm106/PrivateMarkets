/**
 * The home page composer: one box that asks the assistant. The assistant reads
 * the work already under way before it answers, and offers to start a workflow
 * only when nothing covers the request. Everything here is pure.
 */

import type { HomeSummary } from './home';

export const COMPOSE_HINT = 'The assistant answers in its panel, starting from the work already under way. It asks before it starts anything.';

/** Why the box cannot be sent yet, or null when it can. */
export function composeProblem(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return 'Type a question or a task.';
  if (trimmed.length > 4000) return 'Keep it under 4,000 characters.';
  return null;
}

/** A few things to ask, chosen from what is waiting. Each is sent to the assistant as typed. */
export function suggestions(summary: HomeSummary | null): string[] {
  const out: string[] = [];
  if (summary?.reviews) out.push('What is waiting on my decision, and which should I look at first?');
  if (summary?.failures) out.push('What failed recently, and what would fix it?');
  if (summary?.urgentExceptions) out.push('Which records have the most urgent data quality exceptions?');
  for (const fallback of ['Which records changed most this week?', 'Where is data quality weakest right now?', 'What can you help me with here?']) {
    if (out.length >= 3) break;
    out.push(fallback);
  }
  return out.slice(0, 3);
}

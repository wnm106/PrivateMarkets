/**
 * The shape of a morning brief, written as markdown so it reads the same in
 * the briefing chat, and read back into topic cards on the home page.
 *
 *   > <lens: who it is written for and the window, e.g. Portfolio manager · past week>
 *
 *   <overview: the analyst's read across everything followed>
 *
 *   ## <topic title>
 *   > <what it is> · <status> · [Open](/path)
 *
 *   **<headline: the one line that matters>**
 *
 *   - <key point>
 *   - <key point>
 *
 *   <the fuller summary: paragraphs, tables, ### sub-heads>
 *
 * A brief written before this shape has no topics: all of it is the overview.
 */

export type BriefStatus = 'ACTION' | 'WATCH' | 'ON_TRACK' | 'QUIET';

export const BRIEF_STATUS_LABEL: Record<BriefStatus, string> = {
  ACTION: 'Needs action',
  WATCH: 'Watch',
  ON_TRACK: 'On track',
  QUIET: 'Quiet',
};

const STATUS_BY_LABEL = new Map(Object.entries(BRIEF_STATUS_LABEL).map(([code, label]) => [label.toLowerCase(), code as BriefStatus]));

export interface BriefTopic {
  title: string;
  /** What the topic is: Fund, Deal, Feed, Alerts. */
  kind: string;
  status: BriefStatus;
  /** A page inside the app, or null. */
  href: string | null;
  headline: string;
  points: string[];
  /** The fuller summary, as markdown. */
  detail: string;
}

export interface BriefDoc {
  /** Who the brief is written for and what window it covers. Empty on older briefs. */
  lens?: string;
  overview: string;
  topics: BriefTopic[];
}

/** Only a path inside the app is linked. */
export function appPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = value.trim();
  return path.startsWith('/') && !path.startsWith('//') && !/\s/.test(path) ? path : null;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Turns a heading the model wrote into one the parser cannot mistake for a topic. */
function demote(markdown: string): string {
  return markdown.replace(/^#{1,2}\s+/gm, '### ').trim();
}

export function renderBrief(doc: BriefDoc): string {
  const parts: string[] = [];
  if (doc.lens && oneLine(doc.lens)) parts.push(`> ${oneLine(doc.lens)}`);
  const overview = demote(doc.overview || '');
  if (overview) parts.push(overview);
  for (const topic of doc.topics) {
    const meta = [oneLine(topic.kind) || 'Topic', BRIEF_STATUS_LABEL[topic.status] || BRIEF_STATUS_LABEL.QUIET];
    const href = appPath(topic.href);
    if (href) meta.push(`[Open](${href})`);
    const lines = [`## ${oneLine(topic.title) || 'Untitled topic'}`, `> ${meta.join(' · ')}`];
    if (topic.headline) lines.push('', `**${oneLine(topic.headline).replace(/\*\*/g, '')}**`);
    const points = topic.points.map(oneLine).filter(Boolean);
    if (points.length > 0) lines.push('', ...points.map((point) => `- ${point}`));
    const detail = demote(topic.detail || '');
    if (detail) lines.push('', detail);
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

const META_LINK = /\[([^\]]*)\]\(([^)\s]+)\)/;

function parseTopic(title: string, body: string): BriefTopic {
  const lines = body.split('\n');
  let index = 0;
  const skipBlank = () => {
    while (index < lines.length && !lines[index].trim()) index += 1;
  };

  let kind = 'Topic';
  let status: BriefStatus = 'QUIET';
  let href: string | null = null;
  skipBlank();
  if (lines[index]?.startsWith('>')) {
    const meta = lines[index].replace(/^>\s*/, '');
    const link = meta.match(META_LINK);
    if (link) href = appPath(link[2]);
    const fields = meta.replace(META_LINK, '').split('·').map((field) => field.trim()).filter(Boolean);
    for (const field of fields) {
      const known = STATUS_BY_LABEL.get(field.toLowerCase());
      if (known) status = known;
      else if (kind === 'Topic') kind = field;
    }
    index += 1;
  }

  let headline = '';
  skipBlank();
  const bold = lines[index]?.trim().match(/^\*\*(.+)\*\*$/);
  if (bold) {
    headline = bold[1].trim();
    index += 1;
  }

  const points: string[] = [];
  skipBlank();
  while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
    points.push(lines[index].replace(/^\s*[-*]\s+/, '').trim());
    index += 1;
  }

  return { title, kind, status, href, headline, points, detail: lines.slice(index).join('\n').trim() };
}

export function parseBrief(markdown: string | null | undefined): BriefDoc {
  const text = (markdown || '').replace(/\r\n/g, '\n');
  const sections = text.split(/^## (.+)$/m);
  // split with a capture: [overview, title1, body1, title2, body2, ...]
  let overview = (sections[0] || '').trim();
  let lens: string | undefined;
  const first = overview.match(/^> (.+)(?:\n|$)/);
  if (first) {
    lens = first[1].trim();
    overview = overview.slice(first[0].length).trim();
  }
  const topics: BriefTopic[] = [];
  for (let i = 1; i < sections.length; i += 2) {
    topics.push(parseTopic(sections[i].trim(), sections[i + 1] || ''));
  }
  return lens ? { lens, overview, topics } : { overview, topics };
}

/** A topic's drill-in, split at its level headings (### Fund summary, ### Positional movement...): what comes before the first, and each level. */
export function topicSections(detail: string): { intro: string; sections: Array<{ title: string; body: string }> } {
  const parts = (detail || '').split(/^### (.+)$/m);
  const sections: Array<{ title: string; body: string }> = [];
  for (let i = 1; i < parts.length; i += 2) sections.push({ title: parts[i].trim(), body: (parts[i + 1] || '').trim() });
  return { intro: (parts[0] || '').trim(), sections };
}

/** A stable key for a topic, for the URL. */
export function topicKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'topic';
}

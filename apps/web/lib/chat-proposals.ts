import { isDesignerProposal } from '@/lib/designer-bridge';

/** A designer proposal the assistant wrote as a fenced json block. */
export interface ChatProposal {
  raw: string;
  value: Record<string, any>;
}

interface Found extends ChatProposal {
  start: number;
  end: number;
}

const OPEN = /```json[^\S\n]*\n?/gi;

function parseStrict(body: string): unknown | null {
  try {
    return JSON.parse(body);
  } catch {
    // A trailing comma is the usual slip; anything else is not a proposal.
    try {
      return JSON.parse(body.replace(/,(\s*[}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

/**
 * Every fenced json block that is a designer proposal, with where it sits in the text.
 * An htmlTemplate can itself hold three backticks, so each later fence is tried as the
 * close until the body parses.
 */
function findProposals(text: string): { found: Found[]; cutOff: number | null } {
  const found: Found[] = [];
  let cutOff: number | null = null;
  OPEN.lastIndex = 0;
  let open: RegExpExecArray | null;
  while ((open = OPEN.exec(text))) {
    const bodyStart = open.index + open[0].length;
    let close = text.indexOf('```', bodyStart);
    let hit: Found | null = null;
    while (close >= 0) {
      const body = text.slice(bodyStart, close);
      const parsed = parseStrict(body);
      if (parsed && isDesignerProposal(parsed)) {
        hit = { raw: body.trim(), value: parsed, start: open.index, end: close + 3 };
        break;
      }
      close = text.indexOf('```', close + 3);
    }
    if (hit) {
      found.push(hit);
      OPEN.lastIndex = hit.end;
      continue;
    }
    // A proposal the reply never closed (it stopped mid-block): hide it rather than dump it.
    const rest = text.slice(bodyStart);
    if (/^\s*\{\s*"(dashboardName|narrativeName|experienceName|htmlTemplate|dataQueries|description)"/.test(rest) && text.indexOf('```', bodyStart) < 0) {
      cutOff = open.index;
      break;
    }
  }
  return { found, cutOff };
}

/** Pulls fenced json blocks that look like designer proposals out of assistant text. */
export function extractProposals(text: string): ChatProposal[] {
  return findProposals(text).found.map(({ raw, value }) => ({ raw, value }));
}

/**
 * The reply as the chat bubble shows it: proposal blocks removed (the proposal card
 * shows them), and a note where a proposal was cut off before it finished.
 */
export function withoutProposals(text: string): string {
  const { found, cutOff } = findProposals(text);
  if (!found.length && cutOff == null) return text;
  let out = '';
  let at = 0;
  for (const item of found) {
    out += text.slice(at, item.start);
    at = item.end;
  }
  if (cutOff != null) {
    out += text.slice(at, cutOff);
    out += '\n\n_The draft stopped before it was complete. Ask me to send it again._';
  } else {
    out += text.slice(at);
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * The design a proposal leaves behind: each proposal's fields laid over the earlier ones,
 * so a revision that only changes the layout still previews with the earlier queries.
 */
export function mergedProposal(proposals: readonly ChatProposal[]): Record<string, any> {
  return proposals.reduce<Record<string, any>>((acc, item) => ({ ...acc, ...item.value }), {});
}

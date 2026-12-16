/**
 * How a held change reads on its confirmation card.
 *
 * A tool that words its own change (its review) is shown that way. Any other
 * call is laid out as labelled facts, so the person never has to read the
 * request itself to know what they are confirming. The exact request stays
 * available under "Technical details".
 */

import type { ChangeSummary } from '@tapestrai/mcp-server/src/lib/types';

const MAX_FACTS = 40;

/** create_entity, entityName or COVENANT_LEVEL as words: "Create entity". */
export function plainLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\bid\b/g, 'ID')
    .replace(/\bids\b/g, 'IDs');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

function leafWords(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'blank';
  if (value === true || value === 'true') return 'Yes';
  if (value === false || value === 'false') return 'No';
  return String(value);
}

function factsOf(value: unknown, label: string, out: Array<{ label: string; value: string }>): void {
  if (Array.isArray(value)) {
    if (value.length === 0) return;
    if (value.every((item) => item === null || typeof item !== 'object')) {
      out.push({ label, value: value.map(leafWords).join(', ') });
      return;
    }
    value.forEach((item, index) => factsOf(item, value.length > 1 ? `${label} ${index + 1}` : label, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) factsOf(inner, label ? `${label}: ${plainLabel(key).toLowerCase()}` : plainLabel(key), out);
    return;
  }
  out.push({ label, value: leafWords(value) });
}

/** The card for a held call: the tool's own wording, or its arguments as labelled facts. */
export function changeSummary(held: { tool: string; serverName: string; args: Record<string, unknown>; summary?: ChangeSummary; kind?: string }): ChangeSummary {
  if (held.summary) return held.summary;
  const facts: Array<{ label: string; value: string }> = [];
  factsOf(held.args || {}, '', facts);
  const where = held.kind === 'internal' || held.serverName === 'Tapestrai' ? '' : ` in ${held.serverName}`;
  return {
    title: `${plainLabel(held.tool)}${where}`,
    items: facts.length ? [{ heading: '', facts: facts.slice(0, MAX_FACTS) }] : [],
    warnings: facts.length > MAX_FACTS ? [`${facts.length - MAX_FACTS} more values are not listed here. Open Technical details to see them.`] : [],
  };
}

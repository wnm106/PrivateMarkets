/**
 * The value the person right-clicked and chose Ask Assistant on. The chat panel sends it
 * inside the screen data as `selected`, but a page's screen data can be far larger than the
 * prompt's budget, and the fitter cuts from the end, where `selected` sits. So it is taken
 * out of the screen data and given to the model on its own, whole, ahead of the page.
 */
import { fitScreenJson } from './screen-fit';

/** The selection is small; this is room for every competing source and every worked-out part. */
const MAX_SELECTED_JSON = 12000;

/** The screen data without its selection, and the selection on its own. */
export function splitSelected(snapshot: Record<string, unknown>): {
  rest: Record<string, unknown>;
  selected: Record<string, unknown> | null;
} {
  const { selected, ...rest } = snapshot;
  return {
    rest,
    selected: selected && typeof selected === 'object' && !Array.isArray(selected) ? (selected as Record<string, unknown>) : null,
  };
}

/** The prompt block that tells the model what the person picked and how to answer about it. */
export function selectedValueBlock(selected: Record<string, unknown> | null): string {
  if (!selected) return '';
  const { json } = fitScreenJson(selected, MAX_SELECTED_JSON);
  const label = typeof selected.label === 'string' ? selected.label : '';
  const isAttribute = typeof selected.entityId === 'string' && typeof selected.attributeCode === 'string';
  const isWorked = typeof selected.workedOut === 'string' || Array.isArray(selected.parts);
  const how = [
    'The user right-clicked one value on screen and chose Ask Assistant, so it is selected in chat. "This value", "this figure", "this", "it" and a question with no subject mean this value. Never say that nothing is selected.',
    'Answer about it first, quoting its value, record, attribute and the As Of and Known dates below.',
    isAttribute
      ? `"Where does this come from" is answered from its sources below: say which source supplied the value that shows, when it was received, why it wins (pinned source, resolution rule or precedence rank) and what every other source said. When sources below is missing or empty, call get_field_lineage with entityId ${JSON.stringify(selected.entityId)} and attributeCode ${JSON.stringify(selected.attributeCode)} at the As Of date before you answer. If it is calculated, give its formula and the inputs it uses.`
      : '',
    isWorked
      ? '"How is this worked out" and "where does this come from" are answered from workedOut and parts below: give the formula, then each part with its value, in order. Each part can be right-clicked on screen for its own sources.'
      : '',
  ].filter(Boolean).join(' ');
  return `\n\n## Selected value${label ? `: ${label}` : ''}\n${how}\n${json}`;
}

/**
 * Onboarding runs (docs/ONBOARDING.md, "Save and finish later"): a flow kept so it can be picked up again.
 *
 * - DRAFT: saved before anything was created. Its input is what was filled in.
 * - OPEN: created with gaps. Its input holds each record it made as `id`, so the same flow reopens on
 *   those records and fills in what they still lack.
 * - DONE: created, or finished, with nothing left. DISCARDED: a draft let go.
 *
 * What is left on an open run is worked out again from the records each time it is read, not trusted
 * from the row: a field filled in on the record's own page closes its gap too.
 *
 * Pure: store.ts reads and writes the rows.
 */
import { catalogFlow, gapCount, isBlank, type OnboardingCatalog, type OnboardingInput, type OnboardingPlan, type PlanGap, type RecordInput } from './plan';
import { FLOWS, type FlowKey, type FlowNode } from './flows';

export type RunStatus = 'DRAFT' | 'OPEN' | 'DONE' | 'DISCARDED';

export const RUN_STATUS_LABELS: Record<RunStatus, string> = { DRAFT: 'Draft', OPEN: 'Created, to finish', DONE: 'Done', DISCARDED: 'Discarded' };

/** A record a run made. */
export interface RunRecord { ref: string; id: string; domain: string; code: string; name: string; label: string }

export interface OnboardingRun {
  id: string;
  flow: FlowKey;
  status: RunStatus;
  title: string;
  /** What was filled in; on an open run each record made carries its id. */
  input: OnboardingInput;
  records: RunRecord[];
  /** What is left: worked out from the records when the run is read. */
  gaps: PlanGap[];
  toFinish: number;
  rootEntityId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/**
 * The input with each record the plan made or filled in carrying its id, and blank rows left out, so the
 * same flow reopens on the records. Refs follow the planner's: root key, then /child or /child[n].
 */
export function inputWithIds(flowKey: FlowKey, catalog: Pick<OnboardingCatalog, 'steps'> | null, input: OnboardingInput, ids: Map<string, string>): OnboardingInput {
  const flow = catalogFlow(flowKey, catalog);
  const walk = (node: FlowNode, raw: RecordInput, ref: string): RecordInput => {
    const out: RecordInput = raw.existingId ? { existingId: raw.existingId } : { ...raw, children: undefined };
    const id = ids.get(ref);
    if (!raw.existingId && id) {
      out.id = id;
      // Its name and code are on file now.
      delete out.name;
      delete out.code;
    }
    if (raw.existingId) return out;
    const children: Record<string, RecordInput[]> = {};
    for (const child of node.children || []) {
      const rows = (raw.children?.[child.key] || []).filter((row) => !isBlank(row));
      if (!child.many) {
        if (rows.length) children[child.key] = [walk(child, rows[0], `${ref}/${child.key}`)];
        continue;
      }
      children[child.key] = rows.map((row, index) => walk(child, row, `${ref}/${child.key}[${index}]`));
    }
    out.children = children;
    return out;
  };
  const root = walk(flow.root, input.root || {}, flow.root.key);
  // The fund's books are set up when the fund is made; reopening does not set them again.
  return { ...input, root, books: root.id ? [] : input.books };
}

/** The records a run holds after a write: the ones made now and the ones it made before, by ref. */
export function runRecords(plan: OnboardingPlan, made: Array<{ ref: string; id: string; code: string; name: string }>): RunRecord[] {
  const byRef = new Map(made.map((row) => [row.ref, row]));
  const out: RunRecord[] = [];
  for (const record of plan.records) {
    const created = byRef.get(record.ref);
    if (created) out.push({ ref: record.ref, id: created.id, domain: record.domain, code: created.code, name: created.name, label: record.label });
    else if (record.edited && record.id) out.push({ ref: record.ref, id: record.id, domain: record.domain, code: record.code || '', name: record.name, label: record.label });
  }
  return out;
}

/** Every record id an input says this onboarding made. */
export function madeIds(input: RecordInput | null | undefined, out: string[] = []): string[] {
  if (!input) return out;
  if (input.id && !input.existingId) out.push(String(input.id));
  for (const rows of Object.values(input.children || {})) for (const row of rows || []) madeIds(row, out);
  return out;
}

/**
 * The input to reopen with: each record made shows its values on file (at the user's As Of and Known),
 * so what is typed over them is what changes.
 */
export function inputWithValuesOnFile(input: OnboardingInput, current: Map<string, Record<string, string>>, onFile?: Map<string, { name: string; code: string }>): OnboardingInput {
  const walk = (raw: RecordInput): RecordInput => {
    const out: RecordInput = { ...raw };
    if (raw.id && !raw.existingId) {
      out.attributes = { ...(current.get(raw.id) || {}) };
      // Shown, not sent back: its name and code are on file.
      const found = onFile?.get(raw.id);
      if (found) Object.assign(out, { name: found.name, code: found.code });
    }
    if (raw.children) out.children = Object.fromEntries(Object.entries(raw.children).map(([key, rows]) => [key, (rows || []).map(walk)]));
    return out;
  };
  return { ...input, root: walk(input.root || {}) };
}

/** Where a run stands after a write: done when nothing is left. */
export const statusAfterWrite = (plan: OnboardingPlan): RunStatus => (plan.gaps.length ? 'OPEN' : 'DONE');

/** A draft's title: what it would make, from the name typed so far. */
export function draftTitle(flowKey: FlowKey, input: OnboardingInput): string {
  const name = typeof input.root?.name === 'string' ? input.root.name.trim() : '';
  return `New ${FLOWS[flowKey].label.toLowerCase()}${name ? `: ${name}` : ''}`;
}

const ROWS_CAP = 40;

/** What the Unfinished tab shows: drafts and runs with something left, oldest first within each. */
export function unfinishedStory(runs: OnboardingRun[], today: string) {
  const age = (iso: string) => Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)) / 86_400_000));
  const open = runs.filter((run) => run.status === 'OPEN');
  const drafts = runs.filter((run) => run.status === 'DRAFT');
  const row = (run: OnboardingRun) => ({
    title: run.title,
    flow: FLOWS[run.flow]?.label || run.flow,
    status: RUN_STATUS_LABELS[run.status],
    startedBy: run.createdByName || 'Someone in the client',
    started: run.createdAt.slice(0, 10),
    ageDays: age(run.createdAt),
    lastSaved: run.updatedAt.slice(0, 10),
    records: run.records.length,
    toFinish: run.status === 'OPEN' ? run.toFinish : null,
    left: run.gaps.slice(0, 6).map((gap) => gap.text),
  });
  return {
    openCount: open.length,
    draftCount: drafts.length,
    fieldsToFinish: gapCount(open.flatMap((run) => run.gaps)),
    open: open.slice(0, ROWS_CAP).map(row),
    drafts: drafts.slice(0, ROWS_CAP).map(row),
  };
}

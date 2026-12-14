/**
 * What the New records page tells the assistant (docs/SURFACE_TABS.md): one tab per flow, built here
 * from the catalog and the plan the tab draws, for the page and for read_surface alike.
 */
import { FLOW_KEYS, FLOWS, flowNodes, type FlowKey, type FlowNode } from './flows';
import { catalogFlow, nodeLayout, planSummary, type OnboardingCatalog, type OnboardingPlan } from './plan';
import { unfinishedStory, type OnboardingRun } from './runs';

export interface OnboardingTabView {
  catalog: OnboardingCatalog;
  /** The last Check of what is filled in, if any. */
  plan: OnboardingPlan | null;
}

/** The Unfinished tab: onboardings kept to pick up again. */
export const UNFINISHED_TAB = 'unfinished';

export const ONBOARDING_TAB_INFO: Record<string, { label: string; purpose: string; howToRead: string }> = {
  ...Object.fromEntries(FLOW_KEYS.map((key) => [FLOWS[key].slug, { label: FLOWS[key].label, purpose: FLOWS[key].purpose, howToRead: FLOWS[key].howToRead }])),
  [UNFINISHED_TAB]: {
    label: 'Unfinished',
    purpose: 'Which onboardings are waiting to be finished: drafts saved before anything was created, and records created with gaps that the same flow reopens on.',
    howToRead: 'A draft has made nothing yet. "Created, to finish" means its records are on file and some required fields, related records or links are still to give; toFinish counts each missing field and each missing related record or link. What is left is worked out again from the records at the As Of and Known dates, so a field filled in on the record page no longer shows. Anyone in the client can continue one.',
  },
};

const ROWS_CAP = 40;

/** How one record of a flow is filled in: picked or new, what is required, what is under More fields. */
function recordGuide(node: FlowNode, catalog: OnboardingCatalog, under: FlowNode | null) {
  const domain = catalog.domains[node.domain];
  const layout = nodeLayout(node, domain);
  return {
    record: node.label,
    entityType: domain?.name || node.domain,
    under: under?.label || null,
    how: node.mode === 'PICK_OR_NEW' ? `One on file, or a new one${node.optional ? ' (may be left out)' : ''}` : node.many ? 'New, as many rows as needed' : 'New',
    template: layout.template?.name || 'None set up',
    mustFill: layout.upFront.filter((field) => field.mustFill).map((field) => field.name),
    upFront: layout.upFront.filter((field) => !field.mustFill).map((field) => field.name),
    moreFields: layout.more.reduce((sum, group) => sum + group.fields.length, 0),
    moreSections: layout.more.map((group) => group.section),
    linksItMustHave: (domain?.requiredParents || []).map((rule) => catalog.domains[rule.requiredDomainCode]?.name || rule.requiredDomainCode),
  };
}

/** The plan as the Check step shows it: missing first, then what is made and linked. */
export function checkStory(plan: OnboardingPlan) {
  return {
    title: plan.title,
    ready: plan.blocking.length === 0,
    complete: plan.blocking.length === 0 && plan.gaps.length === 0,
    missing: plan.blocking,
    toFinishLater: plan.gaps.map((gap) => gap.text),
    notes: plan.warnings,
    summary: planSummary(plan),
    valuesFrom: plan.valuesFrom,
    records: plan.records.slice(0, ROWS_CAP).map((row) => ({
      record: row.label, name: row.name, entityType: row.domainName, status: row.isNew ? 'New' : row.edited ? 'Made earlier, filling in' : 'On file', code: row.code,
      values: row.fields.map((field) => `${field.name}: ${field.value}`),
      stillMissing: row.missing,
    })),
    links: plan.links.slice(0, ROWS_CAP).map((link) => `${link.parentName} → ${link.childName} (${link.name})`),
    books: plan.books.map((book) => `${book.basisLabel}, ${book.modeLabel}, from ${book.startsOn}`),
  };
}

export function onboardingTab(key: FlowKey, view: OnboardingTabView | null) {
  const info = ONBOARDING_TAB_INFO[FLOWS[key].slug];
  if (!view) return { ...info, data: null };
  // The client's own steps are part of the flow the tab shows.
  const flow = catalogFlow(key, view.catalog);
  const nodes = flowNodes(flow);
  const guide = nodes.map(({ node, path }) => {
    const under = path.length > 1 ? nodes.find((row) => row.path.join('/') === path.slice(0, -1).join('/'))?.node || null : null;
    return recordGuide(node, view.catalog, under);
  });
  return {
    ...info,
    data: {
      records: guide,
      books: flow.books ? { bases: view.catalog.bases.map((basis) => `${basis.label}${basis.engineReady ? '' : ' (reported only)'}`), coverage: ['Shadow', 'Book of record', 'Reported only'] } : null,
      check: view.plan ? checkStory(view.plan) : null,
    },
  };
}

/** The Unfinished tab, from the runs it lists; null while they load. */
export function unfinishedTab(runs: OnboardingRun[] | null, today: string) {
  return { ...ONBOARDING_TAB_INFO[UNFINISHED_TAB], data: runs ? unfinishedStory(runs, today) : null };
}

/** Every tab, the open one with its last Check, and Unfinished. */
export function onboardingTabs(views: Partial<Record<FlowKey, OnboardingTabView | null>>, unfinished: { runs: OnboardingRun[] | null; today: string } = { runs: null, today: '' }) {
  return {
    ...Object.fromEntries(FLOW_KEYS.map((key) => [FLOWS[key].slug, onboardingTab(key, views[key] || null)])),
    [UNFINISHED_TAB]: unfinishedTab(unfinished.runs, unfinished.today),
  } as Record<string, ReturnType<typeof onboardingTab> | ReturnType<typeof unfinishedTab>>;
}

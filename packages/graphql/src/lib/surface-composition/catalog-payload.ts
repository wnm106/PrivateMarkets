/**
 * Turns the tabs the surface editor sends into the payload for
 * public.save_surface_catalog. Pure: every row is named by code, so the
 * database can write the whole catalog in one transaction.
 */

import type { ApplicabilityCondition, ApplicabilityOperator, ApplicabilityRules } from './resolve';

export interface ConditionInput {
  attributeCode?: string;
  operator?: string;
  value?: unknown;
  group?: number;
  join?: string;
}

export interface LayoutInput {
  name?: string;
  mode?: string;
  conditions?: ConditionInput[];
  recordNames?: string[];
}

export interface TabInput {
  slotCode?: string | null;
  name?: string;
  appearance?: string;
  conditions?: ConditionInput[];
  layouts?: LayoutInput[];
}

/** Another client's component on this surface. It is written back unchanged after a save. */
export interface ComponentOverlay {
  clientId: string;
  componentCode: string;
  componentName: string;
  description: string | null;
  displayOrder: number;
  panelKey: string | null;
  isActive: boolean;
  slotCode: string;
  variantCode: string | null;
  experienceCode: string | null;
}

/**
 * What the surface held before the save, for the fields the editor does not
 * carry. Without it every save would reset them.
 */
export interface PriorCatalog {
  /** Tab description by slot code. */
  slotDescriptions: ReadonlyMap<string, string | null>;
  /** Layout by `${slotCode}/${variantCode}`. */
  variants: ReadonlyMap<string, { name: string; description: string | null }>;
  /** The surface owner's components by component code. */
  components: ReadonlyMap<string, { name: string; description: string | null; displayOrder: number }>;
}

export interface CatalogPayload {
  experiences: Array<{
    code: string;
    name: string;
    description: string;
    is_baseline: boolean;
    priority: number;
    display_order: number;
    rules: ApplicabilityRules;
  }>;
  slots: Array<{
    code: string;
    name: string;
    description: string;
    display_order: number;
    optionality: 'always' | 'when_qualified';
  }>;
  variants: Array<{
    slot_code: string;
    code: string;
    name: string;
    description: string;
    priority: number;
    required: string[];
  }>;
  components: Array<{
    slot_code: string;
    variant_code: string | null;
    experience_code: string | null;
    code: string;
    name: string;
    description: string | null;
    display_order: number;
    client_id: string | null;
    panel_key: string | null;
    is_active: boolean;
  }>;
}

const BASELINE = 'BASELINE';
const SLOT_ALWAYS = 'On every record.';
const SLOT_WHEN = 'Only when the rule qualifies.';

/** A description someone wrote is kept. One this module generated follows the tab's new state. */
function keptSlotDescription(prior: string | null | undefined): string | null {
  return prior && prior !== SLOT_ALWAYS && prior !== SLOT_WHEN ? prior : null;
}

function keptDescription(prior: { name: string; description: string | null } | undefined): string | null {
  return prior?.description && prior.description !== prior.name ? prior.description : null;
}

export function asTabs(raw: unknown): TabInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('A surface needs at least one tab.');
  }
  return raw.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('A tab is missing its definition.');
    return entry as TabInput;
  });
}

const VALUE_OPERATORS = new Set<ApplicabilityOperator>(['equals', 'not_equals', 'gt', 'gte', 'lt', 'lte']);
const LIST_OPERATORS = new Set<ApplicabilityOperator>(['in', 'not_in']);
const BARE_OPERATORS = new Set<ApplicabilityOperator>(['is_null', 'is_not_null', 'relationship_present', 'relationship_absent']);

/** A condition that cannot be evaluated stops the save. It is never dropped. */
function ruleConditions(conditions: ConditionInput[] | undefined, tabName: string): ApplicabilityCondition[] {
  const unfinished = () => new Error(`A condition on ${tabName} is not finished.`);
  return (conditions || []).map((condition) => {
    const operator = condition.operator as ApplicabilityOperator;
    if (!condition.attributeCode) throw unfinished();
    const rule: ApplicabilityCondition = { attributeCode: String(condition.attributeCode), operator };
    if (VALUE_OPERATORS.has(operator)) {
      if (condition.value === undefined || condition.value === null || condition.value === '') throw unfinished();
      rule.value = String(condition.value);
    } else if (LIST_OPERATORS.has(operator)) {
      const list = Array.isArray(condition.value) ? condition.value.map(String).filter(Boolean) : [];
      if (list.length === 0) throw unfinished();
      rule.value = list;
    } else if (!BARE_OPERATORS.has(operator)) {
      throw new Error(`A condition on ${tabName} uses an operator surfaces cannot read.`);
    }
    rule.group = Number.isInteger(condition.group) && Number(condition.group) > 0 ? Number(condition.group) : 1;
    rule.join = condition.join === 'OR' ? 'OR' : 'AND';
    return rule;
  });
}

function uniqueCode(preferred: string | null | undefined, name: string, used: Set<string>): string {
  const raw = (preferred || name || 'TAB').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  let code = raw || 'TAB';
  let suffix = 2;
  while (used.has(code)) {
    code = `${raw || 'TAB'}_${suffix++}`.slice(0, 100);
  }
  used.add(code);
  return code;
}

export function buildCatalogPayload(
  tabs: TabInput[],
  options: {
    /** Owner of the surface being saved. Its components carry this client. */
    surfaceClientId: string | null;
    /** Host panel each component or slot code mounted before the save. */
    panelByCode: ReadonlyMap<string, string | null>;
    overlays: readonly ComponentOverlay[];
    prior?: PriorCatalog;
  },
): CatalogPayload {
  const payload: CatalogPayload = {
    experiences: [{
      code: BASELINE,
      name: 'Baseline',
      description: 'On every record.',
      is_baseline: true,
      priority: 100,
      display_order: 1,
      rules: { logic: 'AND', conditions: [] },
    }],
    slots: [],
    variants: [],
    components: [],
  };

  const usedSlots = new Set<string>();
  const usedExperiences = new Set<string>([BASELINE]);

  for (const [index, tab] of tabs.entries()) {
    const name = (tab.name || '').trim() || `Tab ${index + 1}`;
    const slotCode = uniqueCode(tab.slotCode, name, usedSlots);
    const optionality = tab.appearance === 'when' ? 'when_qualified' as const : 'always' as const;
    const layouts: LayoutInput[] = Array.isArray(tab.layouts) && tab.layouts.length > 0
      ? tab.layouts
      : [{ name, mode: 'everyone', conditions: [], recordNames: [] }];

    let gateCode: string | null = null;
    // A conditional tab with no condition of its own, whose layouts each have a rule,
    // opens when one of them matches. An empty gate would close it on every record.
    const openedByLayouts = (tab.conditions || []).length === 0
      && layouts.every((layout) => layout.mode === 'rule' || layout.mode === 'records');
    if (optionality === 'when_qualified' && !openedByLayouts) {
      gateCode = uniqueCode(`GATE_${slotCode}`, name, usedExperiences);
      payload.experiences.push({
        code: gateCode,
        name,
        description: 'Decides whether this tab is open.',
        is_baseline: false,
        priority: 10,
        display_order: index + 2,
        rules: { conditions: ruleConditions(tab.conditions, name) },
      });
    }

    payload.slots.push({
      code: slotCode,
      name,
      description: keptSlotDescription(options.prior?.slotDescriptions.get(slotCode))
        ?? (optionality === 'when_qualified' ? SLOT_WHEN : SLOT_ALWAYS),
      display_order: index + 1,
      optionality,
    });

    for (const [layoutIndex, layout] of layouts.entries()) {
      const layoutName = (layout.name || '').trim() || name;
      const mode = layout.mode === 'records' || layout.mode === 'rule' ? layout.mode : 'everyone';
      const recordNames = (layout.recordNames || []).map((record) => String(record)).filter(Boolean);
      const conditions: ApplicabilityCondition[] = mode === 'records'
        ? recordNames.map((record) => ({ attributeCode: 'ENTITY_NAME', operator: 'equals' as const, value: record }))
        : mode === 'rule' ? ruleConditions(layout.conditions, name) : [];
      // A layout with no rule would reach every record and take the default's place.
      if (mode !== 'everyone' && conditions.length === 0) {
        throw new Error(`Layout ${layoutName} on ${name} needs a condition or a record.`);
      }

      let layoutCode: string | null = null;
      if (conditions.length > 0) {
        layoutCode = uniqueCode(`LAYOUT_${slotCode}_${layoutIndex + 1}`, layoutName, usedExperiences);
        payload.experiences.push({
          code: layoutCode,
          name: layoutName,
          description: 'Decides which layout fills this tab.',
          is_baseline: false,
          priority: 10,
          display_order: 100 + index * 10 + layoutIndex,
          rules: mode === 'records' ? { logic: 'OR', conditions } : { conditions },
        });
      }

      const code = layouts.length === 1 ? slotCode : `${slotCode}_${layoutIndex + 1}`;
      const priorComponent = options.prior?.components.get(code);
      payload.variants.push({
        slot_code: slotCode,
        code,
        name: layoutName,
        description: keptDescription(options.prior?.variants.get(`${slotCode}/${code}`)) ?? layoutName,
        priority: mode === 'everyone' ? 100 : 10 + layoutIndex,
        required: [gateCode, layoutCode].filter((entry): entry is string => Boolean(entry)),
      });
      payload.components.push({
        slot_code: slotCode,
        variant_code: code,
        experience_code: layoutCode ?? gateCode ?? BASELINE,
        code,
        name: layoutName,
        description: keptDescription(priorComponent) ?? layoutName,
        display_order: priorComponent?.displayOrder ?? layoutIndex + 1,
        client_id: options.surfaceClientId,
        panel_key: options.panelByCode.get(code) ?? options.panelByCode.get(slotCode) ?? null,
        is_active: true,
      });
    }
  }

  for (const overlay of options.overlays) {
    payload.components.push({
      slot_code: overlay.slotCode,
      variant_code: overlay.variantCode,
      experience_code: overlay.experienceCode,
      code: overlay.componentCode,
      name: overlay.componentName,
      description: overlay.description,
      display_order: overlay.displayOrder,
      client_id: overlay.clientId,
      panel_key: overlay.panelKey,
      is_active: overlay.isActive,
    });
  }

  return payload;
}

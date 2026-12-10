/**
 * Checking an onboarding before anything is written (docs/ONBOARDING.md): which records it makes, which
 * it links to on file, the links between them, and what is missing.
 *
 * The rules are the catalog's: a new record carries every field its template marks required, plus the
 * few its flow cannot do without, and every link its entity type must have (required-parents.ts). Codes
 * must be free. A record picked from those on file must be of the right type.
 *
 * Pure: store.ts reads the catalog and the records on file, and writes the plan.
 */
import { requiredParentMessage, unmetRequiredParents, type RequiredParentRule } from '../required-parents';
import { FLOWS, flowWithSteps, type ClientStep, type FlowDefinition, type FlowKey, type FlowLink, type FlowNode, type LinkEnd } from './flows';

// ---------------------------------------------------------------------------------------------------
// The catalog a flow is drawn from

export interface CatalogField {
  code: string;
  name: string;
  dataType: string;
  /** The template marks it required. */
  required: boolean;
  section: string | null;
  order: number;
  description: string | null;
}

export interface CatalogTemplate {
  code: string;
  name: string;
  fields: CatalogField[];
  /** The client's own template for the type, which a new record takes before the shared one. */
  own?: boolean;
}

export interface CatalogDomain {
  domain: string;
  name: string;
  templates: CatalogTemplate[];
  /** The template a new record takes unless another is chosen. */
  defaultTemplate: string | null;
  /** Links a record of this type must have (relationship types marked required). */
  requiredParents: RequiredParentRule[];
}

export interface OnboardingCatalog {
  flow: FlowKey;
  domains: Record<string, CatalogDomain>;
  /** Relationship names by code. */
  relationships: Record<string, string>;
  /** The bases a fund's books can keep (the fund flow). */
  bases: Array<{ code: string; label: string; engineReady: boolean }>;
  /** The client's own steps for this flow (client_onboarding_steps); none means the shared flow. */
  steps?: ClientStep[];
}

/** The flow a catalog is for, with the client's own steps applied. */
export const catalogFlow = (flowKey: FlowKey, catalog: Pick<OnboardingCatalog, 'steps'> | null | undefined): FlowDefinition => flowWithSteps(FLOWS[flowKey], catalog?.steps);

export const COVERAGE_MODES: Array<[string, string]> = [['SHADOW', 'Shadow'], ['BOOK_OF_RECORD', 'Book of record'], ['REPORTING_ONLY', 'Reported only']];

/** The template a node's record takes: the one chosen, else the type's default, else its first. */
export function templateOf(domain: CatalogDomain | undefined, chosen?: string | null): CatalogTemplate | null {
  if (!domain) return null;
  return domain.templates.find((row) => row.code === chosen)
    || domain.templates.find((row) => row.code === domain.defaultTemplate)
    || domain.templates[0]
    || null;
}

/** The default: the client's own template, else the type's standard one (<TYPE>_STANDARD), else the one with the most fields. */
export function defaultTemplateCode(domainCode: string, templates: CatalogTemplate[]): string | null {
  const own = templates.filter((row) => row.own).sort((a, b) => b.fields.length - a.fields.length)[0];
  if (own) return own.code;
  const standard = templates.find((row) => row.code === `${domainCode}_STANDARD`);
  if (standard) return standard.code;
  return [...templates].sort((a, b) => b.fields.length - a.fields.length || a.code.localeCompare(b.code))[0]?.code || null;
}

export interface LaidOutField extends CatalogField {
  /** Must be given before the record can be made: the template's required fields and the flow's needs. */
  mustFill: boolean;
}

export interface NodeLayout {
  template: CatalogTemplate | null;
  /** Shown first: the required fields, then the flow's essentials. */
  upFront: LaidOutField[];
  /** The rest of the template, by section, under More fields. */
  more: Array<{ section: string; fields: LaidOutField[] }>;
}

/** Which fields a node shows up front and which under More fields. */
export function nodeLayout(node: FlowNode, domain: CatalogDomain | undefined, chosenTemplate?: string | null): NodeLayout {
  const template = templateOf(domain, chosenTemplate);
  if (!template) return { template: null, upFront: [], more: [] };
  const needs = new Set(node.needs || []);
  const byCode = new Map(template.fields.map((field) => [field.code, field]));
  const laid = (field: CatalogField): LaidOutField => ({ ...field, mustFill: field.required || needs.has(field.code) });
  const upFrontCodes = [
    ...template.fields.filter((field) => field.required || needs.has(field.code)).sort((a, b) => a.order - b.order).map((field) => field.code),
    ...node.essentials.filter((code) => byCode.has(code)),
  ];
  const seen = new Set<string>();
  const upFront: LaidOutField[] = [];
  for (const code of upFrontCodes) {
    if (seen.has(code)) continue;
    seen.add(code);
    upFront.push(laid(byCode.get(code)!));
  }
  const groups = new Map<string, LaidOutField[]>();
  for (const field of [...template.fields].sort((a, b) => a.order - b.order)) {
    if (seen.has(field.code)) continue;
    const section = field.section || 'Other fields';
    groups.set(section, [...(groups.get(section) || []), laid(field)]);
  }
  return { template, upFront, more: [...groups.entries()].map(([section, fields]) => ({ section, fields })) };
}

// ---------------------------------------------------------------------------------------------------
// What is filled in

export interface RecordInput {
  /** A record picked from those on file. */
  existingId?: string | null;
  name?: string | null;
  code?: string | null;
  template?: string | null;
  description?: string | null;
  attributes?: Record<string, unknown> | null;
  /** The records under this one, by the child node's key. A single related record is a list of one. */
  children?: Record<string, RecordInput[] | null | undefined> | null;
}

export interface BookInput { basis: string; mode: string; startsOn: string }

export interface OnboardingInput {
  root: RecordInput;
  /** The day the new records' values hold from. Blank is today. */
  valuesFrom?: string | null;
  books?: BookInput[] | null;
}

export interface OnFile { id: string; name: string; code: string; domain: string }

export interface PlanContext {
  catalog: OnboardingCatalog;
  /** The records picked, as on file. */
  existing: Map<string, OnFile>;
  /** Codes already in use, when known: a made-up code is numbered past them, a given one refused. */
  takenCodes: Set<string>;
  today: string;
}

// ---------------------------------------------------------------------------------------------------
// The plan

export interface PlannedField { code: string; name: string; value: string }

export interface PlannedRecord {
  ref: string;
  nodeKey: string;
  label: string;
  domain: string;
  domainName: string;
  isNew: boolean;
  /** The record on file, when picked. */
  id: string | null;
  name: string;
  code: string | null;
  /** The code was typed in, so it is not numbered past one on file. */
  codeGiven: boolean;
  template: string | null;
  templateName: string | null;
  description: string | null;
  fields: PlannedField[];
  /** The record it sits under in the flow. */
  under: string | null;
}

export interface PlannedLink { code: string; name: string; parentRef: string; childRef: string; parentName: string; childName: string }

export interface OnboardingPlan {
  flow: FlowKey;
  title: string;
  valuesFrom: string;
  records: PlannedRecord[];
  links: PlannedLink[];
  books: Array<BookInput & { basisLabel: string; modeLabel: string }>;
  blocking: string[];
  warnings: string[];
}

const NUMERIC = new Set(['NUMBER', 'DECIMAL', 'CURRENCY', 'INTEGER', 'PERCENTAGE', 'PERCENT', 'FLOAT']);
export const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** A value as text, or null when blank. */
export function valueText(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw === 'object' && !Array.isArray(raw) && 'value' in (raw as Record<string, unknown>)) return valueText((raw as { value: unknown }).value);
  if (Array.isArray(raw)) return raw.length ? raw.map(String).join(',') : null;
  const text = String(raw).trim();
  return text === '' ? null : text;
}

/** Why a value does not fit its field's type, or null when it does. */
export function badValue(field: CatalogField, value: string): string | null {
  const type = field.dataType.toUpperCase();
  if (NUMERIC.has(type) && !Number.isFinite(Number(value.replace(/,/g, '')))) return `${field.name} must be a number`;
  if (type === 'INTEGER' && !Number.isInteger(Number(value.replace(/,/g, '')))) return `${field.name} must be a whole number`;
  if (type === 'DATE' && !isDay(value.slice(0, 10))) return `${field.name} must be a date`;
  if (type === 'BOOLEAN' && !/^(true|false|yes|no)$/i.test(value)) return `${field.name} must be yes or no`;
  return null;
}

/** A new record's code from its name, with the entity type in front: ISSUER-OSPREY-COLD-CHAIN. */
export const codeFromName = (domain: string, name: string) =>
  `${domain}-${name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 80).replace(/-+$/, '');

const isBlank = (input: RecordInput | null | undefined): boolean => {
  if (!input) return true;
  if (input.existingId) return false;
  if (valueText(input.name) || valueText(input.code)) return false;
  if (Object.values(input.attributes || {}).some((value) => valueText(value) != null)) return false;
  return !Object.values(input.children || {}).some((rows) => (rows || []).some((row) => !isBlank(row)));
};

export function planOnboarding(flowKey: FlowKey, input: OnboardingInput, context: PlanContext): OnboardingPlan {
  const { catalog } = context;
  const flow: FlowDefinition = catalogFlow(flowKey, catalog);
  const valuesFrom = isDay(input.valuesFrom) ? input.valuesFrom : context.today;
  const plan: OnboardingPlan = { flow: flowKey, title: `New ${flow.label.toLowerCase()}`, valuesFrom, records: [], links: [], books: [], blocking: [], warnings: [] };
  if (input.valuesFrom && !isDay(input.valuesFrom)) plan.blocking.push('Give the day the values hold from as a date.');
  if (valuesFrom > context.today) plan.warnings.push(`The values hold from ${valuesFrom}, after today: until then the new records show no values.`);

  const usedCodes = new Set<string>();
  const byRef = new Map<string, PlannedRecord>();
  /** The record each top-level node holds (the root and its single related records), for node: links. */
  const topRefs = new Map<string, string>();
  const pendingLinks: Array<{ link: FlowLink; self: string; up: string | null }> = [];
  /** Related records already asked for, so the type's required link is not asked for twice. */
  const askedFor = new Set<string>();

  const nameOf = (template: string | undefined, record: { upName: string; index: number; childNames: Map<string, string> }) =>
    (template || '').replace('{up}', record.upName).replace('{n}', String(record.index + 1)).replace(/\{(\w+)\}/g, (_, key: string) => record.childNames.get(key) || key);

  const visit = (node: FlowNode, raw: RecordInput, ref: string, up: PlannedRecord | null, index: number): PlannedRecord => {
    const domain = catalog.domains[node.domain];
    const domainName = domain?.name || node.label;
    const where = up ? `${node.label}${node.many ? ` ${index + 1}` : ''}` : node.label;
    let record: PlannedRecord;
    if (raw.existingId) {
      const onFile = context.existing.get(raw.existingId);
      if (!onFile) plan.blocking.push(`${where}: the record picked is not on file, or you cannot see it.`);
      else if (onFile.domain !== node.domain) plan.blocking.push(`${where}: ${onFile.name} is not ${domainName.match(/^[aeiou]/i) ? 'an' : 'a'} ${domainName}.`);
      record = {
        ref, nodeKey: node.key, label: node.label, domain: node.domain, domainName, isNew: false, id: raw.existingId,
        name: onFile?.name || raw.existingId, code: onFile?.code || null, codeGiven: true, template: null, templateName: null, description: null, fields: [], under: up?.ref || null,
      };
    } else {
      if (node.mode === 'PICK_OR_NEW' && !domain) plan.blocking.push(`${where}: ${domainName} is not set up for this client.`);
      const template = templateOf(domain, raw.template);
      if (domain && !template) plan.blocking.push(`${where}: ${domainName} has no template to make a record from. Add one on Admin, Entity types.`);
      const layout = nodeLayout(node, domain, template?.code);
      const fields: PlannedField[] = [];
      const given = new Map(Object.entries(raw.attributes || {}).map(([code, value]) => [code, valueText(value)]));
      for (const field of template?.fields || []) {
        const value = given.get(field.code);
        if (value == null) continue;
        const bad = badValue(field, value);
        if (bad) plan.blocking.push(`${where}: ${bad}.`);
        fields.push({ code: field.code, name: field.name, value: field.dataType.toUpperCase() === 'DATE' ? value.slice(0, 10) : value });
      }
      for (const code of given.keys()) {
        if (given.get(code) != null && template && !template.fields.some((field) => field.code === code)) plan.warnings.push(`${where}: ${code} is not on the ${template.name} template, so it is left out.`);
      }
      const required = [...layout.upFront, ...layout.more.flatMap((group) => group.fields)].filter((field) => field.mustFill && !fields.some((row) => row.code === field.code));
      // A required yes/no left blank is a no: an unticked box is an answer.
      for (const field of required.filter((row) => row.dataType === 'BOOLEAN')) fields.push({ code: field.code, name: field.name, value: 'false' });
      const missing = required.filter((field) => field.dataType !== 'BOOLEAN');
      if (missing.length) plan.blocking.push(`${where}: give ${missing.map((field) => field.name).join(', ')}.`);
      record = {
        ref, nodeKey: node.key, label: node.label, domain: node.domain, domainName, isNew: true, id: null,
        name: valueText(raw.name) || '', code: valueText(raw.code), codeGiven: Boolean(valueText(raw.code)), template: template?.code || null, templateName: template?.name || null,
        description: valueText(raw.description), fields, under: up?.ref || null,
      };
    }
    plan.records.push(record);
    byRef.set(ref, record);
    if (!up || (!up.under && !node.many)) topRefs.set(node.key, ref);
    for (const link of node.links) pendingLinks.push({ link, self: ref, up: up?.ref || null });

    // The records under it: a single related record (one on file, or new), or rows.
    const childNames = new Map<string, string>();
    for (const child of node.children || []) {
      const rows = (raw.children?.[child.key] || []).filter((row) => !isBlank(row));
      if (!child.many) {
        if (rows.length > 1) plan.blocking.push(`${where}: give one ${child.label.toLowerCase()}.`);
        if (!rows.length) {
          if (!child.optional) {
            plan.blocking.push(`${where}: pick the ${child.label.toLowerCase()} on file, or set up a new one.`);
            askedFor.add(`${ref}|${child.domain}`);
          }
          continue;
        }
        const childRecord = visit(child, rows[0], `${ref}/${child.key}`, record, 0);
        childNames.set(child.key, childRecord.name);
        continue;
      }
      rows.forEach((row, rowIndex) => visit(child, row, `${ref}/${child.key}[${rowIndex}]`, record, rowIndex));
    }
    // A new record's name: given, or the flow's default from the records around it.
    if (record.isNew && !record.name) {
      if (node.defaultName) record.name = nameOf(node.defaultName, { upName: up?.name || '', index, childNames }).trim();
      else plan.blocking.push(`${where}: give its name.`);
    }
    return record;
  };

  visit(flow.root, input.root || {}, flow.root.key, null, 0);

  // Codes: given ones must be free; made-up ones take the next free number.
  for (const record of plan.records.filter((row) => row.isNew && row.name)) {
    if (record.code) {
      const upper = record.code.trim();
      if (context.takenCodes.has(upper.toUpperCase())) plan.blocking.push(`${record.label} ${record.name}: the code ${upper} is already on file. Give another, or leave it blank to make one.`);
      else if (usedCodes.has(upper.toUpperCase())) plan.blocking.push(`Two new records have the code ${upper}.`);
      usedCodes.add(upper.toUpperCase());
      continue;
    }
    const base = codeFromName(record.domain, record.name) || record.domain;
    let code = base;
    for (let n = 2; context.takenCodes.has(code.toUpperCase()) || usedCodes.has(code.toUpperCase()); n += 1) code = `${base}-${n}`;
    usedCodes.add(code.toUpperCase());
    record.code = code;
  }

  // Links, written when either end is new.
  const resolve = (end: LinkEnd, self: string, up: string | null): string | null => {
    if (end === 'self') return self;
    if (end === 'up') return up;
    return topRefs.get(end.slice('node:'.length)) || null;
  };
  const seenLinks = new Set<string>();
  for (const { link, self, up } of pendingLinks) {
    const parentRef = resolve(link.parent, self, up);
    const childRef = resolve(link.child, self, up);
    if (!parentRef || !childRef || parentRef === childRef) continue;
    const parent = byRef.get(parentRef)!;
    const child = byRef.get(childRef)!;
    if (!parent.isNew && !child.isNew) continue;
    if (link.whenNew && !byRef.get(self)!.isNew) continue;
    const key = `${link.code}|${parentRef}|${childRef}`;
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    plan.links.push({ code: link.code, name: catalog.relationships[link.code] || link.code, parentRef, childRef, parentName: parent.name, childName: child.name });
  }

  // Every new record has the links its entity type must have.
  const domainNames = Object.fromEntries(Object.values(catalog.domains).map((row) => [row.domain, row.name]));
  for (const record of plan.records.filter((row) => row.isNew)) {
    const rules = catalog.domains[record.domain]?.requiredParents || [];
    if (!rules.length) continue;
    const linked = plan.links.flatMap((link) => (link.parentRef === record.ref ? [byRef.get(link.childRef)!.domain] : link.childRef === record.ref ? [byRef.get(link.parentRef)!.domain] : []));
    const attributes = Object.fromEntries(record.fields.map((field) => [field.code, field.value]));
    const unmet = unmetRequiredParents(rules, linked, attributes).filter((rule) => !askedFor.has(`${record.ref}|${rule.requiredDomainCode}`));
    if (unmet.length) plan.blocking.push(`${record.label} ${record.name || ''}`.trim() + `: ${requiredParentMessage(record.domain, unmet, domainNames)}`);
  }

  // The fund's books.
  if (flow.books) {
    for (const [index, row] of (input.books || []).entries()) {
      const basis = catalog.bases.find((item) => item.code === row.basis);
      const mode = COVERAGE_MODES.find(([code]) => code === row.mode);
      if (!basis) plan.blocking.push(`Books ${index + 1}: choose a basis.`);
      if (!mode) plan.blocking.push(`Books ${index + 1}: choose its coverage.`);
      if (!isDay(row.startsOn)) plan.blocking.push(`Books ${index + 1}: give the first day the books keep.`);
      if (plan.books.some((item) => item.basis === row.basis)) plan.blocking.push(`Books: ${basis?.label || row.basis} is given twice.`);
      if (basis && !basis.engineReady) plan.warnings.push(`${basis.label} books are reported only for now: the engine does not run them yet.`);
      plan.books.push({ ...row, basisLabel: basis?.label || row.basis, modeLabel: mode?.[1] || row.mode });
    }
  }

  const root = plan.records[0];
  if (root?.name) plan.title = `New ${flow.label.toLowerCase()}: ${root.name}`;
  const picked = plan.records.filter((row) => !row.isNew);
  if (picked.length) plan.warnings.push(`${picked.map((row) => row.name).join(', ')} ${picked.length === 1 ? 'is' : 'are'} on file: linked, not changed.`);
  plan.blocking = [...new Set(plan.blocking)];
  return plan;
}

/** The plan in a few figures: what it makes and links. */
export function planSummary(plan: OnboardingPlan) {
  const made = plan.records.filter((row) => row.isNew);
  const byType = new Map<string, number>();
  for (const row of made) byType.set(row.domainName, (byType.get(row.domainName) || 0) + 1);
  return {
    newRecords: made.length,
    newByType: [...byType.entries()].map(([type, count]) => ({ type, count })),
    linkedOnFile: plan.records.length - made.length,
    links: plan.links.length,
    values: made.reduce((sum, row) => sum + row.fields.length, 0),
    books: plan.books.length,
    ready: plan.blocking.length === 0,
  };
}

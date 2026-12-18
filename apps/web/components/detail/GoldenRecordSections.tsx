'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EntityData } from './types';
import { SourceAttributedFieldRow, type FieldData } from './SourceAttributedFieldRow';
import type { PinnedSource, SourceDocument } from './attribute-source';
import { type SourceKey } from '@/lib/data';
import { useTemporalStore } from '@/lib/store';
import { useDomainNames } from '@/lib/domain-names';
import { ATTRIBUTE_SECTIONS_QUERY, graphqlQuery } from '@/lib/graphql';
import { EntityReports, REPORTS_TAB_INFO } from '@/components/reporting/EntityReports';
import { DataQualityDashboard, unopenedQualityTabs } from '@/components/quality/DataQualityDashboard';
import { RelationshipEntityGrids } from './RelationshipEntityGrids';
import { RecordTemplateChoices } from './RecordTemplateChoices';
import { RecordDocuments, documentsTabInfo } from '@/components/documents/RecordDocuments';
import { EntityAliases, aliasesTabInfo } from './EntityAliases';
import { classifyRecordRelationships } from '@/lib/relationship-grids';
import { attributeSectionLinks, fieldsForVisibility, fieldsMatchingSearch, groupForDisplay, type AttributeSectionOrder, type FieldVisibility } from '@/lib/attribute-layout';
import { decompileCalcExpression } from '@/lib/calc-expression';
import { useOpenedTabs, usePublishTabs, type TabPayload } from '@/lib/view-context';
import { EntityTimeline, TIMELINE_TAB_INFO } from './EntityTimeline';
import { ActivityGrid } from './ActivityGrid';
import { ACCESS_TAB_INFO, EntityAccessPanel, useCanManageEntityAccess } from '@/components/security/EntityAccessPanel';
import type { ActivityData } from './types';
import { RecordValuesProvider } from '@/components/forms/RecordValues';
import { restrictedLabel, useRestrictedFields } from '@/lib/restricted-values';
import { RecordGraphPanel, useRecordGraph } from '@/components/data-fabric/RecordGraph';
import { scrollUnderStick } from '@/components/layout/StickHeight';

export interface TemplateAttribute {
  attributeCode: string;
  attributeName: string;
  required: boolean;
  displaySection: string;
  sortOrder: number;
  spanColumns?: number | null;
  spanRows?: number | null;
  dataType?: string;
  isDerived?: boolean;
  derivationFormula?: string | null;
  isEditable?: boolean;
}

export interface LineageData {
  attributeCode: string;
  attributeName: string;
  currentValue: string;
  competingValues: Array<{
    source: string;
    sourceName: string;
    value: string;
    precedenceRank: number;
    validFrom: string;
    validTo: string;
    confidenceScore: number | null;
    receivedAt?: string | null;
    /** The file and place on the page the value was read from, when it came from an upload. */
    document?: SourceDocument | null;
  }>;
  resolutionRule: string;
  lastUpdated: string | null;
  pinnedSource?: PinnedSource | null;
}

interface GoldenRecordSectionsProps {
  entity: EntityData;
  templateAttributes?: TemplateAttribute[];
  /** Section order from the record's template. When set, it replaces the entity type's section order. */
  templateSections?: AttributeSectionOrder[] | null;
  lineageData?: LineageData[];
  onAddAttribute?: (attributeCode: string, value: string, source: SourceKey) => void;
  onSourceChange?: (attributeCode: string, newSource: SourceKey) => void;
  onValueChange?: (attributeCode: string, newValue: string) => void;
  /** Saves several fields in one change, such as the levels above a picked GICS value. */
  onValuesChange?: (changes: Record<string, string>) => void | Promise<void>;
  onAddSourceValue?: (attributeCode: string, source: SourceKey, value: string) => void;
  onDeleteSourceValue?: (attributeCode: string, sourceCode: string) => void;
  asOfDate?: string;
  lineageLoaded?: boolean;
  /** Reads the record's values again, after a version is deleted from a timeline. */
  onReload?: () => void | Promise<void>;
  /** Every write to the record, for the Activity tab. Null while it loads. */
  activities?: ActivityData[] | null;
  /** Panels beside the attributes, shown on the Attributes tab only. */
  aside?: ReactNode;
  /** The record's ribbon (its header). Pinned with the tab menu so the page scrolls under both. */
  ribbon?: ReactNode;
}

function formulaLabel(formula: string | null | undefined): string {
  if (!formula) return 'Calculated';
  const shown = decompileCalcExpression(formula.replace(/^CALC_SPEC:/, ''));
  return shown || 'Calculated';
}

const DERIVED_ATTRIBUTE_QUERY = `
  query DerivedAttributes($domainCode: String!) {
    attributeRegister(domainCode: $domainCode) {
      attributeCode
      isDerived
      derivationFormula
    }
  }
`;

export function GoldenRecordSections({
  entity,
  templateAttributes = [],
  templateSections = null,
  lineageData = [],
  onAddAttribute,
  onSourceChange,
  onValueChange,
  onValuesChange,
  onAddSourceValue,
  onDeleteSourceValue,
  asOfDate,
  lineageLoaded = false,
  onReload,
  activities = null,
  aside,
  ribbon,
}: GoldenRecordSectionsProps) {
  const calcRefreshKey = lineageData
    .map((row) => `${row.attributeCode}:${row.currentValue ?? ''}:${row.lastUpdated ?? ''}`)
    .join('|');
  const [tab, setTab] = useState<'attributes' | 'timeline' | 'dashboards' | 'quality' | 'relationships' | 'graph' | 'documents' | 'aliases' | 'access' | 'activity'>('attributes');
  // The record's own graph is read when its tab is first opened; the load and the view are kept here.
  const recordGraph = useRecordGraph(entity.id, tab === 'graph');
  const canManageAccess = useCanManageEntityAccess();
  const [aliasCount, setAliasCount] = useState<number | null>(null);
  const [derivedFormulas, setDerivedFormulas] = useState<Record<string, string>>({});
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  // Restricted fields. One this session may not read has no value from the database, so the
  // screen says so rather than show a blank. None is ever told to the assistant.
  const restricted = useRestrictedFields(entity.id, asOfDate, knowledgeDate);
  const domainCode = entity.domainCode || '';
  const [sectionState, setSectionState] = useState<{ domainCode: string; sections: AttributeSectionOrder[] | null }>({
    domainCode,
    sections: domainCode ? null : [],
  });
  if (sectionState.domainCode !== domainCode) {
    setSectionState({ domainCode, sections: domainCode ? null : [] });
  }
  const domainSections = sectionState.domainCode === domainCode ? sectionState.sections : null;
  const sections = templateSections || domainSections;

  useEffect(() => {
    const domainCode = entity.domainCode;
    if (!domainCode) return;
    let cancelled = false;
    graphqlQuery<
      { attributeRegister: Array<{ attributeCode: string; isDerived?: boolean; derivationFormula?: string | null }> },
      { domainCode: string }
    >(DERIVED_ATTRIBUTE_QUERY, { domainCode }, 'network-only').then((result) => {
      if (cancelled) return;
      const formulas: Record<string, string> = {};
      for (const attribute of result.data?.attributeRegister || []) {
        if (!attribute.isDerived && !attribute.derivationFormula) continue;
        formulas[attribute.attributeCode] = formulaLabel(attribute.derivationFormula);
      }
      setDerivedFormulas(formulas);
    });
    return () => { cancelled = true; };
  }, [entity.domainCode]);

  useEffect(() => {
    if (!domainCode) return;
    let cancelled = false;
    graphqlQuery<{ attributeSections: AttributeSectionOrder[] }, { domainCode: string }>(
      ATTRIBUTE_SECTIONS_QUERY,
      { domainCode },
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      const next = result.data?.attributeSections || [];
      setSectionState((current) => (current.domainCode === domainCode ? { domainCode, sections: next } : current));
    }).catch(() => {
      if (cancelled) return;
      setSectionState((current) => (current.domainCode === domainCode ? { domainCode, sections: [] } : current));
    });
    return () => { cancelled = true; };
  }, [domainCode]);

  const attributes = entity.attributes || {};
  const assignedCodes = new Set(templateAttributes.map((attribute) => attribute.attributeCode));
  // Stored values can exist for attributes owned by another entity type. Once the
  // assignment catalog is loaded, only show attributes assigned to this entity.
  const attributeEntries = Object.entries(attributes).filter(([key]) =>
    assignedCodes.size === 0 || assignedCodes.has(key)
  );
  const populatedEntries = attributeEntries.filter(([, attr]) => hasStoredValue(attr));
  const temporalEntries = lineageData
    .filter((lineage) => hasStoredValue(lineage.currentValue))
    .filter((lineage) => assignedCodes.size === 0 || assignedCodes.has(lineage.attributeCode))
    .map((lineage) => [lineage.attributeCode, { value: lineage.currentValue }] as [string, { value: string }]);
  const displayEntries = lineageLoaded ? temporalEntries : populatedEntries;
  const lineageMap = new Map<string, LineageData>();
  lineageData.forEach((ld) => lineageMap.set(ld.attributeCode, ld));

  // What each field shows, so dependent fields can read the field above them.
  const recordValues: Record<string, string> = {};
  for (const [code, stored] of Object.entries(attributes)) {
    const raw = stored && typeof stored === 'object' && 'value' in stored ? (stored as { value: unknown }).value : stored;
    if (!lineageLoaded && hasStoredValue(raw)) recordValues[code] = String(raw);
  }
  for (const lineage of lineageData) {
    if (hasStoredValue(lineage.currentValue)) recordValues[lineage.attributeCode] = String(lineage.currentValue);
  }

  const listedAttributes: TemplateAttribute[] = [];
  const listedCodes = new Set<string>();
  for (const attribute of templateAttributes) {
    listedCodes.add(attribute.attributeCode);
    listedAttributes.push(attribute);
  }
  for (const [key] of attributeEntries) {
    if (listedCodes.has(key)) continue;
    listedAttributes.push({
      attributeCode: key,
      attributeName: lineageMap.get(key)?.attributeName || key,
      required: false,
      displaySection: 'General',
      sortOrder: 10000,
    });
  }

  const handleSourceChange = (labelOrCode: string, newSrc: SourceKey) => {
    // The SourceAttributedFieldRow passes attributeCode if available, otherwise label
    // We need to pass the attribute code to the parent for proper identification
    onSourceChange?.(labelOrCode, newSrc);
  };

  const handleDrilldown = (_label: string) => {
    // Inline drilldown is handled by SourceAttributedFieldRow
  };

  const parentRelationships = entity.parentRelationships || [];
  const childRelationships = entity.childRelationships || [];
  const related = classifyRecordRelationships(
    entity.domainCode,
    parentRelationships.map((rel) => ({
      entityId: rel.parentEntityId,
      domainCode: rel.parentDomainCode,
      relationshipCode: rel.relationshipCode,
      cardinality: rel.cardinality,
      members: rel.members,
    })),
    childRelationships.map((rel) => ({
      entityId: rel.childEntityId,
      domainCode: rel.childDomainCode,
      relationshipCode: rel.relationshipCode,
      cardinality: rel.cardinality,
      members: rel.members,
    })),
  );
  // Every parent and child is listed, however many there are. An issuer shows all of its
  // statement periods, financial periods, securities and deals.
  const shown = related;
  const relationshipCount = shown.parents.length + shown.children.length;

  // The assistant sees every tab of the record, not only the open one. Only the open tab
  // loads (docs/SURFACE_TABS.md): timeline, documents, aliases, reports and access mount when
  // first opened and then publish themselves. Until then each is published by name, not loaded,
  // and Data quality's tabs with a note saying they are read when that tab is opened.
  const warmed = useOpenedTabs(tab);
  const typeNames = useDomainNames();
  const recordName = entity.entityName || entity.entityCode;
  usePublishTabs(useMemo(() => {
    const unopened: Record<string, TabPayload> = {};
    const add = (key: string, info: Omit<TabPayload, 'data'>) => {
      if (!warmed.has(key)) unopened[key] = { ...info, data: null };
    };
    add('timeline', TIMELINE_TAB_INFO);
    add('documents', documentsTabInfo(recordName));
    add('aliases', aliasesTabInfo(recordName));
    add('dashboards', REPORTS_TAB_INFO);
    if (canManageAccess) add('access', ACCESS_TAB_INFO);
    return warmed.has('quality') ? unopened : { ...unopened, ...unopenedQualityTabs({ domainCode: entity.domainCode, entityId: entity.id }, typeNames) };
  }, [warmed, recordName, canManageAccess, entity.domainCode, entity.id, typeNames]));
  const storedLinks = new Map<string, { relationship?: string; domain?: string | null; name?: string | null; code?: string | null; primary?: boolean | null }>();
  for (const rel of entity.parentRelationships || []) {
    storedLinks.set(rel.parentEntityId, { relationship: rel.relationshipType, domain: rel.parentDomainCode, name: rel.parentEntityName, code: rel.parentEntityCode, primary: rel.isPrimary });
  }
  for (const rel of entity.childRelationships || []) {
    storedLinks.set(rel.childEntityId, { relationship: rel.relationshipType, domain: rel.childDomainCode, name: rel.childEntityName, code: rel.childEntityCode, primary: rel.isPrimary });
  }
  const placed = (refs: Array<{ entityId?: string | null }>) =>
    refs.slice(0, 100).map((ref) => storedLinks.get(ref.entityId || '')).filter((row) => !!row);
  const publishedAttributes = listedAttributes.map((attribute) => {
    const lineage = lineageMap.get(attribute.attributeCode);
    const stored = attributes[attribute.attributeCode];
    const storedValue = stored && typeof stored === 'object' && 'value' in stored ? stored.value : stored;
    const value = lineageLoaded ? lineage?.currentValue : (lineage?.currentValue ?? storedValue);
    // The assistant never reads a restricted value, even one this person may see.
    const restrictedField = restricted.get(attribute.attributeCode);
    const shown = restrictedField
      ? (hasStoredValue(value) || restrictedField.onFile ? 'Restricted: on file' : null)
      : hasStoredValue(value) ? String(value) : null;
    return {
      name: attribute.attributeName || attribute.attributeCode,
      section: attribute.displaySection || 'General',
      value: shown,
      required: attribute.required,
      calculated: Boolean(derivedFormulas[attribute.attributeCode] || attribute.isDerived),
      source: lineage?.competingValues?.find((item) => item.value === lineage.currentValue)?.sourceName || null,
    };
  }).filter((row) => row.value !== null || row.required);
  usePublishTabs({
    activity: {
      label: 'Activity',
      purpose: `Every value written to this ${entity.domainCode || 'record'}, newest first: who wrote it, when, to which field, from which source and for which effective dates.`,
      howToRead: 'written is when the value was saved (system time). effectiveFrom and effectiveTo are the dates the value applies to; an open effectiveTo means it still applies. A null value means the field was cleared. Shows the latest writes known at the Knowledge date.',
      data: activities ? {
        count: activities.length,
        writes: activities.slice(0, 100).map((item) => ({
          written: item.time,
          who: item.who,
          field: item.attribute || item.text,
          value: item.value === '' || item.value == null ? null : item.value,
          source: item.sourceName || null,
          effectiveFrom: item.validFrom || null,
          effectiveTo: item.validTo && !item.validTo.startsWith('9999') ? item.validTo : null,
        })),
      } : null,
    },
    attributes: {
      label: 'Attributes',
      purpose: `The ${entity.domainCode || 'record'}'s attribute values as of the selected dates, with the source that supplied each.`,
      howToRead: `A blank value means nothing was known at the selected As Of and Knowledge dates. "Restricted: on file" means a value is held that needs a permission to read; it is never given to the assistant, so do not guess it or say it is missing. calculated attributes are derived from others and cannot be edited. source is the system the prevailing value came from.${
        entity.domainCode === 'SECURITY'
          ? ' Analytics percentages are percent points: 4.25 is 4.25 percent. Spreads named in basis points are basis points. DV01 and CS01 are the price change in points per 100 of face for a 1 basis point move. Max drawdown is a negative percent.'
          : ''
      }`,
      data: lineageLoaded || displayEntries.length > 0 ? {
        record: entity.entityName,
        code: entity.entityCode,
        count: displayEntries.length,
        ...(publishedAttributes.length > 200 ? { omitted: publishedAttributes.length - 200 } : {}),
        attributes: publishedAttributes.slice(0, 200),
      } : null,
    },
    relationships: {
      label: 'Relationships',
      purpose: `The records this ${entity.domainCode || 'record'} is linked to, above it (parents) and below it (children).`,
      howToRead: 'parents are records this one belongs to or depends on; children are records that belong to it. These lists are already placed the way the screen shows them: for an issuer, its statement periods, financial periods, securities and deals are its children, even though they are stored pointing at the issuer. Describe each record on the side it is listed under, and never call a child a parent. counts give the full number on each side; the lists show up to 100.',
      data: {
        counts: { parents: shown.parents.length, children: shown.children.length },
        parents: placed(shown.parents),
        children: placed(shown.children),
      },
    },
    recordGraph: recordGraph.payload,
  });

  return (
    <div>
      {/* The ribbon and tab menu pin together (.da-stick), so jumps and scrolling stay under both. */}
      <div className="da-stick">
      {ribbon}
      <div className="rec-tabs">
        <SectionTab
          label={`Attributes (${displayEntries.length})`}
          active={tab === 'attributes'}
          onClick={() => setTab('attributes')}
        />
        <SectionTab
          label="Timeline"
          active={tab === 'timeline'}
          onClick={() => setTab('timeline')}
        />
        <SectionTab
          label="Reports"
          active={tab === 'dashboards'}
          onClick={() => setTab('dashboards')}
        />
        <SectionTab
          label="Data quality"
          active={tab === 'quality'}
          onClick={() => setTab('quality')}
        />
        <SectionTab
          label={`Relationships (${relationshipCount})`}
          active={tab === 'relationships'}
          onClick={() => setTab('relationships')}
        />
        <SectionTab
          label="Documents"
          active={tab === 'documents'}
          onClick={() => setTab('documents')}
        />
        <SectionTab
          label={aliasCount == null ? 'Aliases' : `Aliases (${aliasCount})`}
          active={tab === 'aliases'}
          onClick={() => setTab('aliases')}
        />
        {canManageAccess && (
          <SectionTab
            label="Access"
            active={tab === 'access'}
            onClick={() => setTab('access')}
          />
        )}
        {/* Data Fabric sits second to last, just before Activity. */}
        <SectionTab
          label="Data Fabric"
          active={tab === 'graph'}
          onClick={() => setTab('graph')}
        />
        <SectionTab
          label={activities ? `Activity (${activities.length})` : 'Activity'}
          active={tab === 'activity'}
          onClick={() => setTab('activity')}
        />
      </div>
      </div>

      {canManageAccess && warmed.has('access') && (
        <div hidden={tab !== 'access'}>
          <EntityAccessPanel entityId={entity.id} publishAs="access" />
        </div>
      )}
      {tab === 'activity' && <ActivityGrid activities={activities || []} loading={!activities} />}
      {tab === 'graph' && <RecordGraphPanel state={recordGraph} entityName={entity.entityName || entity.entityCode} />}
      {warmed.has('timeline') && (
        <div hidden={tab !== 'timeline'}>
          <EntityTimeline key={entity.id} entityId={entity.id} entityLabel={entity.entityName || entity.entityCode} entityCode={entity.entityCode} domainCode={entity.domainCode} knowledgeDate={knowledgeDate} />
        </div>
      )}
      {warmed.has('documents') && (
        <div hidden={tab !== 'documents'}>
          <RecordDocuments entityId={entity.id} entityName={entity.entityName} />
        </div>
      )}
      {warmed.has('aliases') && (
        <div hidden={tab !== 'aliases'}>
          <EntityAliases
            key={entity.id}
            entityId={entity.id}
            entityName={entity.entityName}
            domainCode={entity.domainCode}
            onCount={setAliasCount}
          />
        </div>
      )}
      {warmed.has('dashboards') && (
        <div hidden={tab !== 'dashboards'}>
          <EntityReports domainCode={entity.domainCode} entityId={entity.id} asOfDate={asOfDate} embedded />
        </div>
      )}
      {warmed.has('quality') && (
        <div hidden={tab !== 'quality'}>
          <DataQualityDashboard active={tab === 'quality'} domainCode={entity.domainCode} entityId={entity.id} />
        </div>
      )}
      <div className={tab === 'attributes' && aside ? 'detail-layout' : undefined}>
      <div>
      {tab !== 'attributes' && tab !== 'relationships' ? null : tab === 'relationships' ? (
        !shown ? (
          <div className="field-section" aria-busy="true">
            <div style={{ padding: '16px 20px', color: 'var(--ink-3)', fontSize: '13px' }}>Loading…</div>
          </div>
        ) : (
          <>
            <RecordTemplateChoices entityId={entity.id} asOfDate={asOfDate} />
            <RelationshipEntityGrids
              entityId={entity.id}
              asOfDate={asOfDate}
              parents={shown.parents}
              children={shown.children}
            />
          </>
        )
      ) : !sections ? (
        <div className="field-section" aria-busy="true">
          <div style={{ padding: '16px 20px', color: 'var(--ink-3)', fontSize: '13px' }}>
            Loading…
          </div>
        </div>
      ) : (
        <RecordValuesProvider values={recordValues} saveMany={onValuesChange} reload={onReload}>
        <AttributeSections
          sections={sections}
          items={listedAttributes.map((templateAttr) => {
          const key = templateAttr.attributeCode;
          const lineage = lineageMap.get(key);
          const stored = attributes[key];
          const attrValue = stored && typeof stored === 'object' && 'value' in stored ? stored.value : stored;
          const attrSource = stored && typeof stored === 'object'
            ? ((stored as any).source_code || (stored as any).source || '')
            : '';

          // Lineage is what was true at this as-of and knowledge time. A missing row is a
          // blank. Do not fill it from the value that is open on the record today.
          const resolvedValue = lineageLoaded ? lineage?.currentValue : (lineage?.currentValue ?? attrValue);
          const hasValue = resolvedValue !== null && resolvedValue !== undefined && resolvedValue !== '' && resolvedValue !== '—';
          const resolvedSource = hasValue
            ? (lineage?.competingValues?.find(cv => cv.value === lineage.currentValue)?.source ?? attrSource)
            : '';

          // Resolve display label from template attributes, fall back to attribute code
          const displayLabel = templateAttr.attributeName || key;
          const formula = derivedFormulas[key] || (templateAttr?.isDerived ? formulaLabel(templateAttr.derivationFormula) : undefined);
          const calculated = Boolean(formula);

          // The formula mark stays on the row. The pill names the source that
          // actually supplied the number, including a feed stored on a calculated attribute.
          const normalizedSource = !hasValue
            ? ''
            : (typeof resolvedSource === 'string' && resolvedSource
              ? resolvedSource.toLowerCase()
              : (calculated ? 'calculated' : ''));
          const storedSourceName = (
            lineage?.competingValues?.find((cv) => cv.value === lineage.currentValue)
            || lineage?.competingValues?.find((cv) => String(cv.source).toLowerCase() === String(resolvedSource).toLowerCase())
          )?.sourceName;

          const fieldData: FieldData = {
            label: displayLabel,
            attributeCode: key,
            dataType: templateAttr?.dataType,
            value: resolvedValue !== null && resolvedValue !== undefined && resolvedValue !== '' ? String(resolvedValue) : '—',
            source: normalizedSource,
            calculated,
            formula,
            storedSourceName,
            precedenceRank: lineage?.competingValues?.find(cv => {
              const normCv = typeof cv.source === 'string' ? cv.source.toLowerCase() : 'manual';
              return normCv === normalizedSource;
            })?.precedenceRank,
            receivedAt: lineage?.competingValues?.find(cv => {
              const normCv = typeof cv.source === 'string' ? cv.source.toLowerCase() : 'manual';
              return normCv === normalizedSource;
            })?.receivedAt,
            competingValues: lineage
              ? (lineage.competingValues || []).map(cv => {
                const normalizedCvSource = (typeof cv.source === 'string' ? cv.source.toLowerCase() : 'manual');
                return {
                  source: normalizedCvSource,
                  sourceName: cv.sourceName,
                  value: cv.value,
                  precedenceRank: cv.precedenceRank,
                  validFrom: cv.validFrom,
                  validTo: cv.validTo,
                  confidenceScore: cv.confidenceScore,
                  receivedAt: cv.receivedAt,
                  document: cv.document ?? null,
                };
              })
              : (lineageLoaded ? [] : undefined),
            resolutionRule: formula || lineage?.resolutionRule,
            pinnedSource: lineage?.pinnedSource ?? null,
            editable: templateAttr.isEditable !== false,
          };

          // A value this session may not read: say whether one is on file, and do not offer to enter one.
          const restrictedField = restricted.get(key);
          const hidden = restrictedField && !restrictedField.readable ? restrictedField : null;
          if (hidden) {
            fieldData.value = restrictedLabel(hidden);
            fieldData.source = '';
            fieldData.competingValues = [];
            fieldData.editable = false;
          }

          return {
            key,
            section: templateAttr.displaySection || 'General',
            sortOrder: templateAttr.sortOrder ?? 0,
            name: displayLabel,
            populated: hidden ? hidden.onFile : hasValue,
            required: templateAttr.required === true,
            value: hidden ? fieldData.value : hasValue ? fieldData.value : null,
            node: (
              <SourceAttributedFieldRow
                field={fieldData}
                required={templateAttr.required === true}
                onDrilldown={handleDrilldown}
                onSourceChange={handleSourceChange}
                onValueChange={onValueChange}
                onAddSourceValue={onAddSourceValue}
                onDeleteSourceValue={onDeleteSourceValue}
                onPinChanged={onReload}
                asOfDate={asOfDate}
                knowledgeDate={knowledgeDate}
                entityId={entity.id}
                entityCode={entity.entityCode}
                calcRefreshKey={calcRefreshKey}
              />
            ),
          };
        })}
        />
        </RecordValuesProvider>
      )}
      </div>
      {tab === 'attributes' && aside ? <div>{aside}</div> : null}
      </div>
    </div>
  );
}

function scrollParent(node: HTMLElement): HTMLElement | Window {
  let parent = node.parentElement;
  while (parent) {
    const overflow = getComputedStyle(parent).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && parent.scrollHeight > parent.clientHeight + 1) return parent;
    parent = parent.parentElement;
  }
  return window;
}

interface AttributeDisplayNode {
  key: string;
  section: string;
  sortOrder: number;
  name: string;
  populated: boolean;
  required: boolean;
  /** The value as shown, for search. */
  value?: string | null;
  node: ReactNode;
}

const FIELD_VISIBILITY: Array<{ value: FieldVisibility; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'required', label: 'Required' },
  { value: 'populated', label: 'Populated' },
  { value: 'missing', label: 'Missing' },
];

function AttributeSections({
  sections,
  items,
}: {
  sections: AttributeSectionOrder[];
  items: AttributeDisplayNode[];
}) {
  const [visibility, setVisibility] = useState<FieldVisibility>('all');
  const [search, setSearch] = useState('');
  const searched = fieldsMatchingSearch(items, search);
  const shown = fieldsForVisibility(searched, visibility);
  const groups = groupForDisplay(shown, sections);
  const links = attributeSectionLinks(groups.map((group) => group.section));
  const sectionNav = links;
  const sectionNavKey = sectionNav.map((item) => encodeURIComponent(item.id)).join('\n');
  const [activeSection, setActiveSection] = useState('');
  const jumpLock = useRef(0);
  const active = sectionNav.some((item) => item.id === activeSection) ? activeSection : (sectionNav[0]?.id || '');
  const showNav = sectionNav.length > 1;
  const populatedCount = searched.filter((item) => item.populated).length;
  const visibilityCount: Record<FieldVisibility, number> = {
    all: searched.length,
    required: searched.filter((item) => item.required).length,
    populated: populatedCount,
    missing: searched.length - populatedCount,
  };

  useEffect(() => {
    const ids = sectionNavKey ? sectionNavKey.split('\n').map((id) => decodeURIComponent(id)) : [];
    const nodes = ids
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => Boolean(node));
    if (!nodes.length) return undefined;
    const scroller = scrollParent(nodes[0]);
    const update = () => {
      if (performance.now() < jumpLock.current) return;
      const edge = scroller instanceof HTMLElement ? scroller.getBoundingClientRect().top : 0;
      // The pinned menu covers the top of the scroller; read sections from just below it.
      const pinned = scroller instanceof HTMLElement ? parseFloat(getComputedStyle(scroller).getPropertyValue('--da-stick-h')) || 0 : 0;
      const line = edge + pinned + 24;
      let current = nodes[0];
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= line) current = node;
      }
      let atBottom = false;
      if (scroller instanceof HTMLElement && scroller.scrollHeight > scroller.clientHeight + 1) {
        atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
      }
      setActiveSection((atBottom ? nodes[nodes.length - 1] : current).id);
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    return () => scroller.removeEventListener('scroll', update);
  }, [sectionNavKey]);

  const jump = (id: string) => {
    jumpLock.current = performance.now() + 1600;
    setActiveSection(id);
    scrollUnderStick(document.getElementById(id));
  };

  const emptyLabel = items.length === 0
    ? 'No attribute values yet.'
    : search.trim() && searched.length === 0
      ? `No fields match "${search.trim()}".`
      : visibility === 'required'
      ? 'No required fields on this record type.'
      : visibility === 'populated'
        ? 'No populated fields.'
        : 'No missing fields.';

  const filter = (
    <div className="attr-field-filter">
      <input
        type="search"
        className="attr-field-search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape') setSearch(''); }}
        placeholder="Search fields or values"
        aria-label="Search attributes"
      />
      <div className="rb-seg small" role="radiogroup" aria-label="Which fields to show">
        {FIELD_VISIBILITY.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={visibility === option.value}
            className={visibility === option.value ? 'on' : ''}
            onClick={() => setVisibility(option.value)}
          >
            {option.label}
            <span className="attr-field-filter-count">{visibilityCount[option.value]}</span>
          </button>
        ))}
      </div>
    </div>
  );

  const body = (
    <>
      {shown.length === 0 && (
        <div className="field-section">
          <div style={{ padding: '16px 20px', color: 'var(--ink-3)', fontSize: '13px' }}>
            {emptyLabel}
          </div>
        </div>
      )}
      {groups.map((group, index) => (
        <div className="field-section" id={links[index]?.id} key={links[index]?.id || group.section}>
          <div className="field-section-head">
            <div className="field-section-name">{group.section}</div>
            <div className="field-section-count">{group.items.length}</div>
          </div>
          {group.items.map((item) => (
            <div key={item.key}>{item.node}</div>
          ))}
        </div>
      ))}
    </>
  );

  const sectionsView = showNav ? (
    <div className="attr-sections">
      <nav className="attr-sections-nav" aria-label="Attribute sections">
        {sectionNav.map((item) => (
          <button
            key={item.id}
            type="button"
            className={active === item.id ? 'on' : ''}
            aria-current={active === item.id ? 'location' : undefined}
            onClick={() => jump(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div>{body}</div>
    </div>
  ) : body;

  return (
    <>
      {filter}
      {sectionsView}
    </>
  );
}

function hasStoredValue(attr: unknown): boolean {
  const value = attr && typeof attr === 'object' && 'value' in attr ? (attr as { value: unknown }).value : attr;
  return value !== null && value !== undefined && value !== '' && value !== '—';
}

function SectionTab({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: '10px 16px',
        fontSize: '13px',
        fontWeight: active ? 600 : 500,
        color: active ? 'var(--accent)' : 'var(--ink-2)',
        background: 'transparent',
        border: 'none',
        borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
        marginBottom: '-2px',
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

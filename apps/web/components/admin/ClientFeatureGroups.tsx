'use client';

import { SURFACE_MANIFESTS } from '@/lib/surface-manifests';
import {
  featureChoice,
  featureMatches,
  featureOn,
  surfaceBuiltFor,
  SWITCHABLE_TOOLS,
  type ClientFeatures,
  type FeatureKind,
} from '@/lib/client-features';

const SURFACES = Object.values(SURFACE_MANIFESTS);

interface Row {
  kind: FeatureKind;
  code: string;
  name: string;
  detail: string;
  /** Why the box cannot be changed for this client, when it cannot. */
  locked?: string;
}

/** The groups that sit above the entity types: every surface, tool and shared workflow. */
function featureRows(features: ClientFeatures, clientCode: string | null): Array<{ title: string; rows: Row[] }> {
  const surfaces: Row[] = SURFACES.map((manifest) => ({
    kind: 'surface',
    code: manifest.code,
    name: manifest.title,
    detail: manifest.description || 'A surface.',
    locked: surfaceBuiltFor(manifest, clientCode) ? undefined : `Built for ${(manifest.clients || []).join(', ')} only`,
  }));
  // A surface's own page link (/s/<code>) goes with the surface, so it is not listed twice.
  const tools: Row[] = SWITCHABLE_TOOLS.filter((tool) => !tool.href.startsWith('/s/')).map((tool) => ({
    kind: 'tool',
    code: tool.href,
    name: tool.label,
    detail: tool.description,
  }));
  const workflows: Row[] = features.workflows.map((workflow) => ({
    kind: 'workflow',
    code: workflow.code,
    name: workflow.name,
    detail: 'Can be started for this client.',
  }));
  return [
    { title: 'Surfaces', rows: surfaces },
    { title: 'Tools', rows: tools },
    { title: 'Workflows', rows: workflows },
  ];
}

/**
 * Surfaces, tools and shared workflows as groups of the Features & Entities tree. A
 * ticked box is on for the client. For a curated client a tenant admin can switch any
 * one on or off; the choice is kept when the client's modules are saved again.
 */
export function ClientFeatureGroups({
  features,
  clientCode,
  who,
  search,
  saving,
  onSwitch,
}: {
  features: ClientFeatures;
  clientCode: string | null;
  who: string;
  search: string;
  saving: boolean;
  onSwitch: (kind: FeatureKind, code: string, on: boolean) => void;
}) {
  const groups = featureRows(features, clientCode)
    .map((group) => ({ ...group, rows: group.rows.filter((row) => featureMatches(search, row.name, row.code, row.detail, group.title)) }))
    .filter((group) => group.rows.length > 0);
  const editable = features.canEdit && features.curated;

  return (
    <>
      {groups.map((group) => (
        <div key={group.title} role="group" aria-label={group.title}>
          <div className="px-4 py-2 bg-gray-50 border-b border-gray-200 text-[12px] font-semibold text-gray-600">{group.title}</div>
          {group.rows.map((row) => {
            const on = featureOn(features, row.kind, row.code);
            const choice = featureChoice(features, row.kind, row.code);
            const label = `${row.name} on for ${who}`;
            return (
              <div key={`${row.kind}:${row.code}`} role="treeitem" aria-selected={false} className="border-b border-gray-100 last:border-b-0">
                <div className="flex flex-wrap items-center gap-3 px-4 py-2" style={{ paddingLeft: '45px' }}>
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                    checked={on}
                    aria-label={label}
                    disabled={!editable || saving || (!!row.locked && !on)}
                    onChange={(event) => onSwitch(row.kind, row.code, event.target.checked)}
                  />
                  <span className={`text-[13px] font-medium ${on ? 'text-gray-900' : 'text-gray-400 line-through'}`}>{row.name}</span>
                  <span className="text-[12px] text-gray-500 min-w-0">{row.detail}</span>
                  {!on && <span className="text-[12px] text-gray-600 bg-gray-100 rounded px-2 py-0.5">Off</span>}
                  {choice && (
                    <span className="text-[12px] text-blue-700 bg-blue-50 rounded px-2 py-0.5">
                      {choice === 'on' ? 'Switched on here' : 'Switched off here'}
                    </span>
                  )}
                  {row.locked && <span className="text-[12px] text-amber-800 bg-amber-50 rounded px-2 py-0.5">{row.locked}</span>}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { defineSurface } from '@tapestrai/surface-sdk';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { attributeText, RECORD_EXPERIENCES_QUERY, type PipelineStage as Stage, type RecordExperience } from './experience';
import { manifest } from './manifest';

interface DealCard {
  id: string;
  entityCode: string;
  entityName: string;
  createdAt?: string | null;
  attributes: Record<string, unknown>;
}

const FALLBACK_STAGES: Stage[] = [
  { code: 'ORIGINATION', label: 'Origination' },
  { code: 'DILIGENCE', label: 'Diligence' },
  { code: 'COMMITTEE', label: 'IC approved' },
  { code: 'ALLOCATION', label: 'Allocation' },
  { code: 'CLOSING', label: 'Closing' },
  { code: 'CLOSED', label: 'Funded' },
];

const STRATEGY_ORDER = ['DIRECT_LENDING', 'OPPORTUNISTIC_CREDIT', 'ASSET_BASED_FINANCE', 'SPECIAL_SITUATIONS', 'REAL_ESTATE_CREDIT'];
const STRATEGY_LABEL: Record<string, string> = {
  DIRECT_LENDING: 'Direct Lending',
  OPPORTUNISTIC_CREDIT: 'Opportunistic Credit',
  ASSET_BASED_FINANCE: 'Asset-Based Finance',
  SPECIAL_SITUATIONS: 'Special Situations',
  REAL_ESTATE_CREDIT: 'Real Estate Credit',
};

const ACTIVE_STAGES = new Set(['ALLOCATION', 'CLOSING']);

/** The attribute and list a strategy's deals are split by under it in the pipeline. */
const SUBTYPE_ATTRIBUTE = 'DEAL_ABF_SUBTYPE';
const SUBTYPE_LIST = 'ABF_SUBTYPE';
/** URL and state value for deals in a split strategy that have no sub type. */
const NO_SUBTYPE = 'none';

interface SubtypeValue { valueCode: string; valueLabel: string; displayOrder: number }

function labelOf(code: string) {
  if (!code) return 'Unassigned';
  return STRATEGY_LABEL[code] || code.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase());
}

function amountOf(raw: unknown): number | null {
  const text = attributeText(raw).replace(/[$,]/g, '');
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function money(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(0)}K`;
  return `$${value.toFixed(0)}`;
}

function dateOf(raw: unknown): number | null {
  const text = attributeText(raw);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDate(ms: number | null): string {
  if (ms == null) return '';
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

type SortKey = 'name' | 'strategy' | 'stage' | 'facility' | 'hold' | 'close';

/** A deal value that points back to its attribute. Right-click opens its sources. */
function Bound({ deal, code, name, value, children }: { deal: DealCard; code: string; name: string; value?: string; children: ReactNode }) {
  const host = useSurfaceHost();
  return (
    <span
      className="attr-inspectable"
      data-attr={code}
      title="Right-click to view sources"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        host.inspectAttribute({ entityId: deal.id, entityName: deal.entityName, domainCode: 'DEAL', attributeCode: code, attributeName: name, value });
      }}
    >
      {children}
    </span>
  );
}

interface Counted { deal: DealCard; facility: number; facilityCode: string; hold: number | null; allocated: number | null; stageLabel: string; needsAttention?: boolean }
type Measure = 'count' | 'facility' | 'hold' | 'allocated' | 'attention';

const MEASURE: Record<Measure, { title: string; formula: string; code: (row: Counted) => string; name: string; amount: (row: Counted) => number | null }> = {
  count: { title: 'Deals', formula: 'The deals counted here, each with its facility size.', code: (row) => row.facilityCode, name: 'Facility Size', amount: (row) => row.facility },
  facility: { title: 'Facility size', formula: 'The sum of each deal\'s facility size (or deal value where no facility size is on file).', code: (row) => row.facilityCode, name: 'Facility Size', amount: (row) => row.facility },
  hold: { title: 'Our target hold', formula: 'The sum of each deal\'s target hold across our funds.', code: () => 'DEAL_TARGET_HOLD', name: 'Target Hold', amount: (row) => row.hold },
  allocated: { title: 'Allocated', formula: 'The sum of what each deal has allocated to our funds so far.', code: () => 'DEAL_ALLOCATED_AMOUNT', name: 'Allocated Amount', amount: (row) => row.allocated },
  attention: { title: 'Need attention', formula: 'Open deals in Allocation or Closing whose allocation is missing or more than 1% of the facility away from the target hold.', code: () => 'DEAL_ALLOCATED_AMOUNT', name: 'Allocated Amount', amount: (row) => row.allocated },
};

/** A figure added up from the deals: right-click lists each deal's value, which opens its sources. */
function Derived({ name, measure, list, shown, children }: { name: string; measure: Measure; list: Counted[]; shown: string; children: ReactNode }) {
  const host = useSurfaceHost();
  const m = MEASURE[measure];
  return (
    <span
      data-derived={name}
      title="Right-click to see how it is worked out"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const rows = (measure === 'attention' ? list.filter((row) => row.needsAttention) : list);
        host.inspectDerived({
          title: `${name}: ${m.title}`,
          value: shown,
          formula: m.formula,
          rows: rows.slice(0, 60).map((row) => {
            const amount = m.amount(row);
            return {
              label: row.deal.entityName,
              sub: row.stageLabel,
              value: amount == null ? '—' : money(amount),
              source: { entityId: row.deal.id, entityName: row.deal.entityName, domainCode: 'DEAL', attributeCode: m.code(row), attributeName: m.name, value: amount == null ? undefined : String(amount) },
            };
          }),
          more: Math.max(0, rows.length - 60),
        });
      }}
    >
      {children}
    </span>
  );
}

function knownBy(knowledgeDate: string, createdAt: string | null | undefined): boolean {
  if (!createdAt) return true;
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return true;
  const text = knowledgeDate.trim();
  const today = new Date().toISOString().slice(0, 10);
  const known = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? (text >= today ? Date.now() : Date.parse(`${text}T23:59:59.999Z`))
    : Date.parse(text.length === 16 ? `${text}:00` : text);
  return !Number.isFinite(known) || created <= known;
}

/** What the board reads, kept for the next visit (host.remember). */
interface PipelineBoard {
  experience: RecordExperience | null;
  deals: DealCard[];
  subtypeValues: SubtypeValue[];
}

function DealPipeline() {
  const host = useSurfaceHost();
  const { asOfDate, knowledgeDate } = host;
  const [strategyParam, setStrategyParam] = host.useQueryParam('strategy');
  const [subParam, setSubParam] = host.useQueryParam('sub');
  // The board this tab last showed at these dates, shown at once while it is read again.
  const boardAsk = { asOfDate, knowledgeDate };
  const [remembered] = useState(() => host.recall?.<PipelineBoard>('board', boardAsk)?.value ?? null);
  const [subtypeValues, setSubtypeValues] = useState<SubtypeValue[]>(() => remembered?.subtypeValues ?? []);
  const [experience, setExperience] = useState<RecordExperience | null>(() => remembered?.experience ?? null);
  const [deals, setDeals] = useState<DealCard[]>(() => remembered?.deals ?? []);
  const [loading, setLoading] = useState(!remembered);
  const [error, setError] = useState<string | null>(null);
  const [strategy, setStrategy] = useState(() => strategyParam || 'all');
  const [sub, setSub] = useState(() => subParam || 'all');
  const [stage, setStage] = useState('all');
  const [query, setQuery] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [view, setView] = useState<'list' | 'timeline'>('list');
  const [group, setGroup] = useState<'strategy' | 'stage' | 'none'>('strategy');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // A split strategy's sub types in the grid stay collapsed until its arrow is chosen.
  const [expandedSubs, setExpandedSubs] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'stage', dir: 1 });

  const load = useCallback(async () => {
    // Keep the current board on screen while a refresh runs; loading starts true for the first load.
    setError(null);
    const [experiences, entities, subtypes] = await Promise.all([
      host.query<{ recordExperiences: RecordExperience[] }>(
        RECORD_EXPERIENCES_QUERY,
        { anchorDomainCode: 'DEAL', isActive: true },
        'network-only',
      ),
      host.query<{ entities: { edges: Array<{ node: DealCard }> } }>(
        `query PipelineDeals($asOfDate: Date, $knowledgeDate: DateTime) {
          entities(filter: { domainCode: "DEAL", isActive: true }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
            edges { node { id entityCode entityName createdAt attributes } }
          }
        }`,
        { asOfDate, knowledgeDate },
        'network-only',
      ),
      host.query<{ referenceList: { values: Array<SubtypeValue & { isActive: boolean }> } | null }>(
        `query PipelineSubtypes($listCode: String) {
          referenceList(listCode: $listCode) { values { valueCode valueLabel displayOrder isActive } }
        }`,
        { listCode: SUBTYPE_LIST },
      ),
    ]);
    const message = experiences.error?.message || entities.error?.message;
    if (message) {
      setError(message);
      setLoading(false);
      return;
    }
    const board: PipelineBoard = {
      experience: (experiences.data?.recordExperiences || []).find((item) => item.pipeline) || null,
      deals: (entities.data?.entities?.edges || []).map((edge) => edge.node),
      // The sub type labels are optional: without the list the codes are shown.
      subtypeValues: [...(subtypes.data?.referenceList?.values || [])].sort((a, b) => a.displayOrder - b.displayOrder),
    };
    setExperience(board.experience);
    setDeals(board.deals);
    setSubtypeValues(board.subtypeValues);
    setLoading(false);
    host.remember?.('board', { asOfDate, knowledgeDate }, board);
    // host identity is stable for the life of the surface
  }, [host, asOfDate, knowledgeDate]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    setStrategy(strategyParam || 'all');
  }, [strategyParam]);
  useEffect(() => {
    setSub(subParam || 'all');
  }, [subParam]);

  const selectSub = (code: string) => {
    setSub(code);
    setSubParam(!code || code === 'all' ? null : code);
  };
  const selectStrategy = (code: string, subCode = 'all') => {
    setStrategy(code);
    setStrategyParam(!code || code === 'all' ? null : code);
    selectSub(code === 'all' ? 'all' : subCode);
  };

  const subLabel = (code: string) => (
    code === NO_SUBTYPE || !code
      ? 'No sub type'
      : subtypeValues.find((item) => item.valueCode === code)?.valueLabel || code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (char) => char.toUpperCase())
  );

  host.useCrumbs(strategy === 'all'
    ? []
    : [
        { label: 'Pipeline', href: host.basePath },
        sub === 'all'
          ? { label: labelOf(strategy) }
          : { label: labelOf(strategy), href: `${host.basePath}?strategy=${encodeURIComponent(strategy)}` },
        ...(sub === 'all' ? [] : [{ label: subLabel(sub) }]),
      ]);

  const stages = experience?.pipeline?.stages?.length ? experience.pipeline.stages : FALLBACK_STAGES;
  const stageAttribute = experience?.pipeline?.stageAttribute || 'DEAL_STAGE';
  const asOfDay = asOfDate.slice(0, 10);
  const rows = useMemo(() => deals.filter((deal) => {
    if (!knownBy(knowledgeDate, deal.createdAt)) return false;
    const opened = attributeText(deal.attributes?.DEAL_DATE).slice(0, 10);
    return !opened || opened <= asOfDay;
  }).map((deal) => {
    let stageCode = attributeText(deal.attributes?.[stageAttribute]);
    const closeDay = attributeText(deal.attributes?.DEAL_TARGET_CLOSE_DATE).slice(0, 10);
    if (stageCode === 'CLOSED' && closeDay && closeDay > asOfDay) stageCode = 'CLOSING';
    const strategyCode = attributeText(deal.attributes?.DEAL_STRATEGY);
    const subtypeCode = attributeText(deal.attributes?.[SUBTYPE_ATTRIBUTE]);
    const facility = amountOf(deal.attributes?.DEAL_FACILITY_SIZE) ?? amountOf(deal.attributes?.DEAL_VALUE) ?? 0;
    const hold = amountOf(deal.attributes?.DEAL_TARGET_HOLD);
    const allocated = amountOf(deal.attributes?.DEAL_ALLOCATED_AMOUNT);
    const close = dateOf(deal.attributes?.DEAL_TARGET_CLOSE_DATE) ?? dateOf(deal.attributes?.DEAL_DATE);
    const gap = hold != null && allocated != null ? hold - allocated : null;
    const needsAttention = ACTIVE_STAGES.has(stageCode) && (gap == null || Math.abs(gap) > facility * 0.01);
    return {
      deal,
      stageCode,
      stageIndex: stages.findIndex((item) => item.code === stageCode),
      stageLabel: stages.find((item) => item.code === stageCode)?.label || 'Unstaged',
      strategyCode,
      subtypeCode,
      sector: attributeText(deal.attributes?.DEAL_SECTOR) || attributeText(deal.attributes?.DEAL_TYPE),
      // Which attribute each shown value came from, so the drill-down opens the right one.
      sectorCode: attributeText(deal.attributes?.DEAL_SECTOR) ? 'DEAL_SECTOR' : 'DEAL_TYPE',
      facilityCode: amountOf(deal.attributes?.DEAL_FACILITY_SIZE) != null ? 'DEAL_FACILITY_SIZE' : 'DEAL_VALUE',
      closeCode: dateOf(deal.attributes?.DEAL_TARGET_CLOSE_DATE) != null ? 'DEAL_TARGET_CLOSE_DATE' : 'DEAL_DATE',
      facility,
      hold,
      allocated,
      close,
      gap,
      needsAttention,
    };
  }), [asOfDay, deals, knowledgeDate, stageAttribute, stages]);

  const strategies = useMemo(() => {
    const present = new Set(rows.map((row) => row.strategyCode).filter(Boolean));
    const ordered = STRATEGY_ORDER.filter((code) => present.has(code));
    for (const code of present) if (!ordered.includes(code)) ordered.push(code);
    if (rows.some((row) => !row.strategyCode)) ordered.push('');
    return ordered;
  }, [rows]);

  // A strategy whose deals carry a sub type is split by it, in the list's order; deals without one go last.
  const subtypesOf = useMemo(() => {
    const byStrategy = new Map<string, string[]>();
    for (const code of strategies) {
      const inStrategy = rows.filter((row) => row.strategyCode === code);
      const present = new Set(inStrategy.map((row) => row.subtypeCode).filter(Boolean));
      if (!present.size) continue;
      const ordered = subtypeValues.map((item) => item.valueCode).filter((value) => present.has(value));
      for (const value of [...present].sort()) if (!ordered.includes(value)) ordered.push(value);
      if (inStrategy.some((row) => !row.subtypeCode)) ordered.push(NO_SUBTYPE);
      byStrategy.set(code, ordered);
    }
    return byStrategy;
  }, [rows, strategies, subtypeValues]);
  const subOf = (row: { subtypeCode: string }) => row.subtypeCode || NO_SUBTYPE;

  const searched = rows.filter((row) => {
    const haystack = `${row.deal.entityName} ${row.deal.entityCode} ${row.sector} ${labelOf(row.strategyCode)} ${row.subtypeCode ? subLabel(row.subtypeCode) : ''}`.toLowerCase();
    if (query.trim() && !haystack.includes(query.trim().toLowerCase())) return false;
    if (attentionOnly && !row.needsAttention) return false;
    return true;
  });
  const visible = searched.filter((row) => (
    (strategy === 'all' || row.strategyCode === strategy)
    && (sub === 'all' || subOf(row) === sub)
    && (stage === 'all' || row.stageCode === stage)
  ));

  const open = visible.filter((row) => row.stageCode !== 'CLOSED');
  const facility = open.reduce((total, row) => total + row.facility, 0);
  const holdTotal = open.reduce((total, row) => total + (row.hold || 0), 0);
  const allocatedTotal = open.reduce((total, row) => total + (row.allocated || 0), 0);
  const attention = open.filter((row) => row.needsAttention).length;

  const maxCount = Math.max(1, ...strategies.flatMap((code) => stages.map((item) => (
    searched.filter((row) => row.strategyCode === code && row.stageCode === item.code).length
  ))));

  const toggleSort = (key: SortKey) => {
    setSort((current) => (current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
  };

  const sorted = (list: typeof visible) => [...list].sort((left, right) => {
    const value = (row: typeof left) => {
      if (sort.key === 'name') return row.deal.entityName;
      if (sort.key === 'strategy') return labelOf(row.strategyCode);
      if (sort.key === 'stage') return row.stageIndex;
      if (sort.key === 'facility') return row.facility;
      if (sort.key === 'hold') return row.hold || 0;
      return row.close || 0;
    };
    const a = value(left);
    const b = value(right);
    const compared = typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b) : Number(a) - Number(b);
    return compared * sort.dir || left.deal.entityName.localeCompare(right.deal.entityName);
  });

  const openDeal = (id: string) => host.navigate(`/deals/${id}/allocation`);

  type Row = typeof visible[number];
  type Group = { id: string; label: string; rows: Row[]; children?: Array<{ id: string; label: string; rows: Row[] }> };
  const groups: Group[] = group === 'strategy'
    ? strategies.map((code) => {
      const id = code || 'none';
      const inGroup = visible.filter((row) => row.strategyCode === code);
      const split = subtypesOf.get(code);
      return {
        id,
        label: labelOf(code),
        rows: inGroup,
        children: split?.map((value) => ({ id: `${id}:${value}`, label: subLabel(value), rows: inGroup.filter((row) => subOf(row) === value) })),
      };
    })
    : group === 'stage'
      ? stages.map((item) => ({ id: item.code, label: item.label, rows: visible.filter((row) => row.stageCode === item.code) }))
      : [{ id: 'all', label: 'All', rows: visible }];
  // The timeline lists one level: a split strategy's sub types stand in for it.
  const timelineGroups = groups.flatMap((item) => (item.children
    ? item.children.map((child) => ({ ...child, label: `${item.label}: ${child.label}` }))
    : [item]));
  const dealRow = (row: Row, indent: '' | 'in' | 'in2') => {
    const ratio = row.hold ? (row.allocated || 0) / row.hold : 0;
    return (
      <tr key={row.deal.id} className={`deal ${indent}`} onClick={() => openDeal(row.deal.id)}>
        <td><span className="pipe-name">{row.deal.entityName}</span><span className="sm2"><Bound deal={row.deal} code={row.sectorCode} name="Sector" value={row.sector}>{row.sector}</Bound></span></td>
        {group !== 'strategy' && (
          <td>
            <Bound deal={row.deal} code="DEAL_STRATEGY" name="Strategy" value={row.strategyCode}>{labelOf(row.strategyCode)}</Bound>
            {row.subtypeCode && <span className="sm2"><Bound deal={row.deal} code={SUBTYPE_ATTRIBUTE} name="ABF Sub Type" value={row.subtypeCode}>{subLabel(row.subtypeCode)}</Bound></span>}
          </td>
        )}
        {group !== 'stage' && (
          <td>
            <span className="pipe-stg">
              <span className="pipe-trk">{stages.map((itemStage, index) => <i key={itemStage.code} className={index <= row.stageIndex ? 'on' : ''} />)}</span>
              <Bound deal={row.deal} code={stageAttribute} name="Stage" value={row.stageCode}>{stages[row.stageIndex]?.label || 'Unstaged'}</Bound>
            </span>
          </td>
        )}
        <td className="r"><Bound deal={row.deal} code={row.facilityCode} name="Facility Size" value={String(row.facility)}>{money(row.facility)}</Bound></td>
        <td className="r"><Bound deal={row.deal} code="DEAL_TARGET_HOLD" name="Target Hold" value={row.hold == null ? undefined : String(row.hold)}>{row.hold != null ? money(row.hold) : '—'}</Bound></td>
        <td>
          {row.hold != null && (
            <span className="pipe-prog"><i style={{ width: `${Math.min(100, ratio * 100)}%` }} /></span>
          )}
          <Bound deal={row.deal} code="DEAL_ALLOCATED_AMOUNT" name="Allocated Amount" value={row.allocated == null ? undefined : String(row.allocated)}>{row.allocated != null ? `${Math.round(ratio * 100)}%` : '—'}</Bound>
        </td>
        <td>
          {row.needsAttention && <span className="pipe-pill bad">needs attention</span>}
          {row.gap != null && row.gap > row.facility * 0.01 && <span className="pipe-pill">{money(row.gap)} unallocated</span>}
        </td>
        <td><Bound deal={row.deal} code={row.closeCode} name="Target Close" value={formatDate(row.close)}>{formatDate(row.close)}</Bound></td>
      </tr>
    );
  };
  const toggleGroup = (id: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleSubs = (id: string) => setExpandedSubs((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const splitIds = [...subtypesOf.entries()].filter(([, list]) => list.length > 0).map(([code]) => code || 'none');

  return (
    <div className="view-fade da pipe">
      <header className="da-ribbon">
        <div className="da-title">
          <span className="da-chip">Pipeline</span>
          <h1>Deal pipeline</h1>
          <p>Where every deal sits in its life cycle, across strategies. Pick a cell to filter the list, then open a deal.</p>
        </div>
        <div className="da-facts">
          <div className="da-fact big"><span>Open deals</span><strong><Derived name="Open deals" measure="count" list={open} shown={String(open.length)}>{open.length}</Derived></strong></div>
          <div className="da-fact"><span>Facility size</span><strong><Derived name="Open deals" measure="facility" list={open} shown={money(facility)}>{money(facility)}</Derived></strong></div>
          <div className="da-fact"><span>Our target hold</span><strong><Derived name="Open deals" measure="hold" list={open} shown={holdTotal ? money(holdTotal) : '—'}>{holdTotal ? money(holdTotal) : '—'}</Derived></strong></div>
          <div className="da-fact"><span>Allocated</span><strong><Derived name="Open deals" measure="allocated" list={open} shown={allocatedTotal ? money(allocatedTotal) : '—'}>{allocatedTotal ? money(allocatedTotal) : '—'}</Derived></strong></div>
        </div>
        <div className="da-holdbox">
          <div className="da-holdtop"><span>Need attention</span><b><Derived name="Open deals" measure="attention" list={open} shown={String(attention)}>{attention}</Derived></b></div>
          <div className="da-bar"><i style={{ width: `${open.length ? Math.min(100, (attention / open.length) * 100) : 0}%` }} /></div>
          <p>{attention ? <><Derived name="Open deals" measure="attention" list={open} shown={String(attention)}>{attention}</Derived> of <Derived name="Open deals" measure="count" list={open} shown={String(open.length)}>{open.length}</Derived> open deals need a look.</> : 'No open deal needs attention.'}</p>
        </div>
      </header>

      {loading && <div className="xp-empty">Loading pipeline…</div>}
      {error && <div className="xp-error">{error}</div>}

      {!loading && (
        <>
          <div className="pipe-board">
            <table className="pipe-mx" aria-label="Deals by strategy and stage">
              <thead>
                <tr>
                  <th>
                    <button type="button" className="hb" aria-pressed={strategy === 'all' && stage === 'all'} onClick={() => { selectStrategy('all'); setStage('all'); }}>
                      Strategy<span className="sx">All stages</span>
                    </button>
                  </th>
                  {stages.map((item) => {
                    const count = searched.filter((row) => row.stageCode === item.code).length;
                    const dollars = searched.filter((row) => row.stageCode === item.code).reduce((total, row) => total + row.facility, 0);
                    return (
                      <th key={item.code}>
                        <button type="button" className="hb" aria-pressed={strategy === 'all' && stage === item.code} onClick={() => { selectStrategy('all'); setStage(stage === item.code ? 'all' : item.code); }}>
                          {item.label}
                          <span className="sx">
                            <Derived name={item.label} measure="count" list={searched.filter((row) => row.stageCode === item.code)} shown={String(count)}>{count} deal{count === 1 ? '' : 's'}</Derived>, <Derived name={item.label} measure="facility" list={searched.filter((row) => row.stageCode === item.code)} shown={money(dollars)}>{money(dollars)}</Derived>
                          </span>
                        </button>
                      </th>
                    );
                  })}
                  <th>All stages</th>
                </tr>
              </thead>
              <tbody>
                {strategies.map((code) => {
                  const inStrategy = searched.filter((row) => row.strategyCode === code);
                  const strategyId = code || 'none';
                  const subs = subtypesOf.get(code) || [];
                  // Sub types show under the strategy while it is expanded, or while one of them is chosen.
                  const subsOpen = expandedSubs.has(strategyId) || (sub !== 'all' && subs.includes(sub));
                  // One matrix row: the strategy, or one of its sub types under it.
                  const matrixRow = (key: string, subCode: string, list: typeof inStrategy, label: string, hasSubs: boolean, open: boolean) => {
                    const rowOn = strategy === code && sub === subCode;
                    const rowName = subCode === 'all' ? label : `${labelOf(code)}: ${label}`;
                    return (
                      <tr key={key} className={`${subCode === 'all' ? '' : 'subrow'}${hasSubs ? ' hassubs' : ''}`}>
                        <th>
                          {hasSubs && (
                            <button
                              type="button"
                              className="subtog"
                              aria-expanded={open}
                              aria-label={`${open ? 'Hide' : 'Show'} ${label} sub types`}
                              title={`${open ? 'Hide' : 'Show'} ${label} sub types`}
                              onClick={() => toggleSubs(strategyId)}
                            >
                              <span aria-hidden="true" style={{ display: 'inline-block', transform: `rotate(${open ? 90 : 0}deg)` }}>▸</span>
                            </button>
                          )}
                          <button type="button" className="hb" aria-pressed={rowOn && stage === 'all'} onClick={() => { if (rowOn && stage === 'all') selectStrategy('all'); else selectStrategy(code, subCode); setStage('all'); }}>
                            {label}
                            <span className="sx">
                              <Derived name={rowName} measure="count" list={list} shown={String(list.length)}>{list.length} deal{list.length === 1 ? '' : 's'}</Derived>, <Derived name={rowName} measure="facility" list={list} shown={money(list.reduce((total, row) => total + row.facility, 0))}>{money(list.reduce((total, row) => total + row.facility, 0))}</Derived>
                            </span>
                          </button>
                        </th>
                        {stages.map((item) => {
                          const cell = list.filter((row) => row.stageCode === item.code);
                          const attn = cell.filter((row) => row.needsAttention).length;
                          const pressed = rowOn && stage === item.code;
                          return (
                            <td key={item.code}>
                              <button
                                type="button"
                                className={`cb ${cell.length ? '' : 'zero'}`}
                                style={{ ['--t' as string]: cell.length / maxCount }}
                                aria-pressed={pressed}
                                onClick={() => {
                                  if (pressed) { selectStrategy('all'); setStage('all'); }
                                  else { selectStrategy(code, subCode); setStage(item.code); }
                                }}
                              >
                                <span className="n"><Derived name={`${rowName}, ${item.label}`} measure="count" list={cell} shown={String(cell.length)}>{cell.length}</Derived></span>
                                <span className="d">{cell.length ? <Derived name={`${rowName}, ${item.label}`} measure="facility" list={cell} shown={money(cell.reduce((total, row) => total + row.facility, 0))}>{money(cell.reduce((total, row) => total + row.facility, 0))}</Derived> : 'none'}</span>
                                {attn > 0 && <span className="at" title={`${attn} need attention`}><Derived name={`${rowName}, ${item.label}`} measure="attention" list={cell} shown={String(attn)}>{attn}</Derived></span>}
                              </button>
                            </td>
                          );
                        })}
                        <td className="tc">
                          <button type="button" className="cb" aria-pressed={rowOn && stage === 'all'} onClick={() => { if (rowOn && stage === 'all') selectStrategy('all'); else selectStrategy(code, subCode); setStage('all'); }}>
                            <span className="n"><Derived name={rowName} measure="count" list={list} shown={String(list.length)}>{list.length}</Derived></span>
                            <span className="d"><Derived name={rowName} measure="facility" list={list} shown={money(list.reduce((total, row) => total + row.facility, 0))}>{money(list.reduce((total, row) => total + row.facility, 0))}</Derived></span>
                          </button>
                        </td>
                      </tr>
                    );
                  };
                  return (
                    <Fragment key={code || 'none'}>
                      {matrixRow(strategyId, 'all', inStrategy, labelOf(code), subs.length > 0, subsOpen)}
                      {subsOpen && subs.map((value) => matrixRow(
                        `${strategyId}:${value}`,
                        value,
                        inStrategy.filter((row) => subOf(row) === value),
                        subLabel(value),
                        false,
                        false,
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="pipe-tools">
            <div className="l">
              <input className="pipe-search" type="search" placeholder="Search deal, sponsor or sector" aria-label="Search deals" value={query} onChange={(event) => setQuery(event.target.value)} />
              <button type="button" className="pipe-chip" aria-pressed={attentionOnly} onClick={() => setAttentionOnly((value) => !value)}>Needs attention</button>
              {strategy !== 'all' && <button type="button" className="pipe-chip on" onClick={() => selectStrategy('all')}>{labelOf(strategy)} ×</button>}
              {sub !== 'all' && <button type="button" className="pipe-chip on" onClick={() => selectSub('all')}>{subLabel(sub)} ×</button>}
              {stage !== 'all' && <button type="button" className="pipe-chip on" onClick={() => setStage('all')}>{stages.find((item) => item.code === stage)?.label} ×</button>}
            </div>
            <div className="r">
              <div className="pipe-seg" role="group" aria-label="View">
                <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>List</button>
                <button type="button" aria-pressed={view === 'timeline'} onClick={() => setView('timeline')}>Timeline</button>
              </div>
              <span className="lbl">Group by</span>
              <div className="pipe-seg" role="group" aria-label="Group by">
                {(['strategy', 'stage', 'none'] as const).map((option) => (
                  <button key={option} type="button" aria-pressed={group === option} onClick={() => setGroup(option)}>
                    {option === 'strategy' ? 'Strategy' : option === 'stage' ? 'Stage' : 'None'}
                  </button>
                ))}
              </div>
              <button type="button" className="btn" onClick={() => { setCollapsed(new Set()); setExpandedSubs(new Set(splitIds)); }}>Expand all</button>
              <button type="button" className="btn" onClick={() => { setCollapsed(new Set(groups.flatMap((item) => [item.id, ...(item.children || []).map((child) => child.id)]))); setExpandedSubs(new Set()); }}>Collapse all</button>
            </div>
          </div>
          <div className="pipe-count">Showing <Derived name="Shown" measure="count" list={visible} shown={String(visible.length)}>{visible.length}</Derived> of <Derived name="All deals" measure="count" list={rows} shown={String(rows.length)}>{rows.length}</Derived> deals</div>

          {view === 'list' ? (
            <div className="pipe-tablewrap">
              <table className="pipe-tab">
                <thead>
                  <tr>
                    {([
                      ['name', 'Deal', ''],
                      ...(group === 'strategy' ? [] : [['strategy', 'Strategy', '']] as const),
                      ...(group === 'stage' ? [] : [['stage', 'Stage', '']] as const),
                      ['facility', 'Facility', 'r'],
                      ['hold', 'Our hold', 'r'],
                      ['alloc', 'Allocated', ''],
                      ['flags', 'Flags', ''],
                      ['close', 'Close', ''],
                    ] as Array<[string, string, string]>).map(([key, label, align]) => (
                      <th key={key} className={align}>
                        {key === 'flags' || key === 'alloc' ? label : (
                          <button type="button" onClick={() => toggleSort(key as SortKey)}>
                            {label}{sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}
                          </button>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((item) => {
                    if (!item.rows.length) return null;
                    const openGroup = !collapsed.has(item.id);
                    const columns = 6 + (group === 'strategy' ? 0 : 1) + (group === 'stage' ? 0 : 1);
                    const header = (id: string, label: string, list: Row[], open: boolean, level: 0 | 1) => (
                      <tr key={`h:${id}`} className={level ? 'grp sub' : 'grp'} onClick={() => toggleGroup(id)}>
                        <td colSpan={columns} style={level ? { paddingLeft: 30 } : undefined}>
                          <span style={{ display: 'inline-block', width: 14, transform: `rotate(${open ? 90 : 0}deg)` }}>▸</span>
                          {label}
                          <span className="gs">
                            <Derived name={label} measure="count" list={list} shown={String(list.length)}>{list.length} deal{list.length === 1 ? '' : 's'}</Derived>, <Derived name={label} measure="facility" list={list} shown={money(list.reduce((total, row) => total + row.facility, 0))}>{money(list.reduce((total, row) => total + row.facility, 0))}</Derived> facility
                          </span>
                        </td>
                      </tr>
                    );
                    const children = (item.children || []).filter((child) => child.rows.length);
                    return (
                      <Fragment key={item.id}>
                        {group !== 'none' && header(item.id, item.label, item.rows, openGroup, 0)}
                        {(group === 'none' || openGroup) && (children.length
                          ? children.map((child) => {
                            const openChild = !collapsed.has(child.id);
                            return (
                              <Fragment key={child.id}>
                                {header(child.id, child.label, child.rows, openChild, 1)}
                                {openChild && sorted(child.rows).map((row) => dealRow(row, 'in2'))}
                              </Fragment>
                            );
                          })
                          : sorted(item.rows).map((row) => dealRow(row, group === 'none' ? '' : 'in')))}
                      </Fragment>
                    );
                  })}
                  {!visible.length && (
                    <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--ink-3)', padding: 28 }}>No deals match these filters.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <PipelineTimeline
              groups={group === 'none' ? [{ id: 'all', label: 'All', rows: sorted(visible) }] : timelineGroups.map((item) => ({ ...item, rows: sorted(item.rows) }))}
              stages={stages}
              collapsed={collapsed}
              grouped={group !== 'none'}
              onToggle={toggleGroup}
              onOpen={openDeal}
            />
          )}
          <div className="page-meta" style={{ marginTop: 10 }}>
            <SurfaceLink href="/deals" className="crumb-link">All deals</SurfaceLink>
          </div>
        </>
      )}
    </div>
  );
}

function PipelineTimeline({
  groups,
  stages,
  collapsed,
  grouped,
  onToggle,
  onOpen,
}: {
  groups: Array<{ id: string; label: string; rows: Array<{ deal: DealCard; stageIndex: number; close: number | null; needsAttention: boolean; sector: string; strategyCode: string }> }>;
  stages: Stage[];
  collapsed: Set<string>;
  grouped: boolean;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const DAY = 86400000;
  const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
  const bars = stages.slice(0, Math.max(1, stages.length - 1));
  const points = groups.flatMap((group) => group.rows.map((row) => row.close || today + 60 * DAY));
  const min = Math.min(today - 80 * DAY, ...(points.length ? points : [today]));
  const max = Math.max(today + 40 * DAY, ...(points.length ? points : [today]));
  const width = Math.ceil((max - min) / DAY) * 3;
  const x = (time: number) => ((time - min) / DAY) * 3;
  const colors = ['color-mix(in srgb, var(--accent) 22%, white)', 'color-mix(in srgb, var(--accent) 40%, white)', 'color-mix(in srgb, var(--accent) 58%, white)', 'color-mix(in srgb, var(--accent) 78%, white)', 'var(--accent)'];

  const rowBar = (row: { deal: DealCard; stageIndex: number; close: number | null; needsAttention: boolean; sector: string }) => {
    const close = row.close || today + 45 * DAY;
    const index = Math.max(0, row.stageIndex);
    return (
      <div key={row.deal.id} className="pipe-tl-row" onClick={() => onOpen(row.deal.id)}>
        <div className="pipe-tl-label" style={{ paddingLeft: grouped ? 28 : 12 }}>
          <span className="pipe-name">{row.deal.entityName}</span>
          <span className="sm2">{row.sector}</span>
          {row.needsAttention && <span className="pipe-pill bad">!</span>}
        </div>
        <div className="pipe-tl-bar" style={{ width }}>
          {bars.map((stage, stageIndex) => {
            const start = close - (bars.length - stageIndex) * 18 * DAY;
            const end = start + 18 * DAY;
            return (
              <span
                key={stage.code}
                className={`pipe-segbar ${stageIndex === index ? 'cur' : ''} ${stageIndex > index ? 'fut' : ''}`}
                style={{ left: x(start), width: Math.max(8, x(end) - x(start)), background: colors[stageIndex % colors.length], color: stageIndex >= 3 ? '#fff' : 'inherit' }}
                title={stage.label}
              >
                {stageIndex === index ? stage.label : ''}
              </span>
            );
          })}
          <span className={`pipe-mark ${index >= bars.length ? 'done' : ''}`} style={{ left: x(close) }} title="Target close" />
          <span className="pipe-today" style={{ left: x(today) }} />
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="pipe-leg">
        {bars.map((stage, index) => (
          <span key={stage.code}><span className="sw" style={{ background: colors[index % colors.length] }} />{stage.label}</span>
        ))}
        <span><span className="sw pipe-mark" style={{ position: 'static', display: 'inline-block', transform: 'rotate(45deg)', width: 8, height: 8 }} />Target close</span>
      </div>
      <div className="pipe-tl">
        <div className="pipe-tl-head">
          <div className="pipe-tl-label">Deal</div>
          <div className="pipe-tl-bar" style={{ width }}>
            <span className="pipe-today" style={{ left: x(today) }} />
          </div>
        </div>
        {groups.map((group) => {
          if (!group.rows.length) return null;
          const open = !collapsed.has(group.id);
          return (
            <div key={group.id}>
              {grouped && (
                <div className="pipe-tl-grp" onClick={() => onToggle(group.id)}>
                  <div className="pipe-tl-label">{open ? '▾' : '▸'} {group.label}<span className="sm2">{group.rows.length}</span></div>
                  <div className="pipe-tl-bar" style={{ width }} />
                </div>
              )}
              {(open || !grouped) && group.rows.map(rowBar)}
            </div>
          );
        })}
      </div>
    </>
  );
}

export default defineSurface({ manifest, Component: DealPipeline });

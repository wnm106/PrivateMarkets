'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { graphqlMutation, graphqlQuery, UPDATE_ENTITY_MUTATION } from '@/lib/graphql';
import { domainHref } from '@/lib/domain-routes';
import { recordViewHref } from '@/lib/record-surfaces';
import { useTemporalStore } from '@/lib/store';
import { IcMemo, MEMO_TAB } from './IcMemo';
import { COMPLIANCE_TAB, ComplianceGaugeList, DealCompliance, useDealComplianceScore } from './DealCompliance';
import { DealHypoPanel, HYPO_HOW_TO_READ, hypoTabData, useDealHypo } from './DealHypo';
import { CapacityRules } from './CapacityRules';
import { overRoom, standingsForFund, type CapacityReading } from '@/lib/capacity-view';
import { EngineRunning } from '@tapestrai/ui';
import { allocationTab, headroomRulesOf, heldByHeadroom, PREVIEW, sizedKeys, type Adjustment, type Cell, type Preview, type Row, type Tranche } from '@/lib/deal-tabs/allocation';
import { DealSyndicate, SYNDICATE_TAB } from './DealSyndicate';
import { CLOSING_TAB, DealClosing } from './DealClosing';
import { DealFunding, FUNDING_TAB } from './DealFunding';
import { DealServicing, SERVICING_TAB } from './DealServicing';
import { DealFinancials, FINANCIALS_TAB } from './DealFinancials';
import { DealPerformance, PERFORMANCE_TAB } from './DealPerformance';
import { RE_PANEL_KEYS, RE_TAB_INFO, RealEstateCredit, type ReTabKey } from './RealEstateCredit';
import { PE_DEAL_TAB_INFO, PE_PANEL_KEYS, PrivateEquityDeal, type PeDealTabKey } from './PrivateEquityDeal';
import { isPeDeal, RETIRED_BALANCE_SHEET_KEY, RETIRED_CAP_TABLE_KEY } from '@/lib/deal-tabs/private-equity';
import { COLLATERAL_TAB, DealCollateral } from './DealCollateral';
import { BORROWING_BASE_TAB, DealBorrowingBase } from './DealBorrowingBase';
import { CAP_STRUCTURE_TAB, DealCapitalStructure } from './DealCapitalStructure';
import { EntityNarratives, NARRATIVE_TAB } from '@/components/reporting/EntityNarratives';
import { DEAL_CONDITIONAL_PANEL_KEYS, DEAL_PANEL_KEYS, mountedPanel, shownPages, useLiveSurface } from '@/components/surfaces/useLiveSurface';
import { useSurfaceNav } from '@/lib/surface-nav';
import { attrBind, InspectValue, useInspectBind, type AttrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { dealStageSnapshot, useDealStage, useDealStageControl } from './DealStageControl';
import { certifyBlockedBy, type Figures } from '@/lib/certification';
import { CertifiedBanner, ReopenButton, SurfaceDatesProvider, useCertification } from '@/components/certification/CertificationScope';

import { ALLOCATION_PROCESS, allocationFigures } from '@tapestrai/graphql/src/lib/allocation-figures';
import { useCertificationControl } from '@/components/certification/CertificationControl';
import { savedVersions } from '@/lib/certification-control';

export { allocationFigures };

/**
 * How wide a tranche's segment is in the strip: its size, with a floor of a twelfth of the
 * stack so a tranche of $0 (a variable funding note undrawn at close) still reads, and equal
 * shares when every tranche is $0. A flex weight of 0 shrinks the segment to its minimum width.
 */
function segmentWeight(size: number, all: Array<{ size: number }>): number {
  const total = all.reduce((sum, item) => sum + Math.max(0, Number(item.size) || 0), 0);
  if (total <= 0) return 1;
  return Math.max(Number(size) || 0, total / 12);
}

const LOCKED = 'This allocation is certified. Reopen it to change it.';
import { usePublishTab, usePublishTabs, useOpenedTabs, usePublishViewContext, type TabPayload } from '@/lib/view-context';


/** Each deal tab the page can show, as the assistant is told of it before it loads. */
const DEAL_TAB_INFO: Record<string, { label: string; purpose: string }> = {
  capStructure: CAP_STRUCTURE_TAB,
  memo: MEMO_TAB,
  syndicate: SYNDICATE_TAB,
  funding: FUNDING_TAB,
  closing: CLOSING_TAB,
  servicing: SERVICING_TAB,
  financials: FINANCIALS_TAB,
  performance: PERFORMANCE_TAB,
  compliance: COMPLIANCE_TAB,
  collateral: COLLATERAL_TAB,
  borrowingBase: BORROWING_BASE_TAB,
  narrative: NARRATIVE_TAB,
};

/**
 * The tabs every deal has, drawn only when the surface cannot be read. Until it answers, only
 * Allocation is drawn, so a tab the deal does not get never flashes up.
 */
const FALLBACK_PAGES: Array<{ slotCode: string; slotName: string; status: string; decision: string; panelKey: string | null }> = [
  { slotCode: 'CAPITAL', slotName: 'Allocation', status: 'RENDERED', decision: '', panelKey: 'capital' },
  { slotCode: 'CAPITAL_STRUCTURE', slotName: 'Capital structure', status: 'RENDERED', decision: '', panelKey: 'capStructure' },
  { slotCode: 'MEMO', slotName: 'IC memo', status: 'RENDERED', decision: '', panelKey: 'memo' },
  { slotCode: 'COMPLIANCE', slotName: 'Compliance', status: 'RENDERED', decision: '', panelKey: 'compliance' },
  { slotCode: 'SYNDICATE', slotName: 'Syndicate', status: 'RENDERED', decision: '', panelKey: 'syndicate' },
  { slotCode: 'FUNDING', slotName: 'Funding', status: 'RENDERED', decision: '', panelKey: 'funding' },
  { slotCode: 'CLOSING', slotName: 'Closing', status: 'RENDERED', decision: '', panelKey: 'closing' },
  { slotCode: 'SERVICING', slotName: 'Servicing', status: 'RENDERED', decision: '', panelKey: 'servicing' },
  { slotCode: 'FINANCIALS', slotName: 'Financials', status: 'RENDERED', decision: '', panelKey: 'financials' },
  { slotCode: 'PERFORMANCE', slotName: 'Performance', status: 'RENDERED', decision: '', panelKey: 'performance' },
  { slotCode: 'NARRATIVE', slotName: 'Narrative', status: 'RENDERED', decision: '', panelKey: 'narrative' },
];

/** The tabs every deal has, for when the surface has not resolved. A conditional tab waits for it. */
const FALLBACK_KEYS = [...DEAL_PANEL_KEYS].filter((key) => !DEAL_CONDITIONAL_PANEL_KEYS.has(key));

const REASONS = [
  ['LIQ', 'Liquidity or reserve constraint'],
  ['CONC', 'Concentration or exposure limit'],
  ['MAND', 'Mandate or guideline restriction'],
  ['TAX', 'Tax or regulatory'],
  ['CONF', 'Conflict of interest or affiliate'],
  ['PORT', 'Portfolio construction or diversification'],
  ['IC', 'Investment committee directive'],
  ['CLNT', 'Client instruction'],
  ['OTH', 'Other (note required)'],
] as const;

const RE_KEYS: ReadonlySet<string> = new Set(RE_PANEL_KEYS);
const PE_KEYS: ReadonlySet<string> = new Set(PE_PANEL_KEYS);

const STRATEGY_LABEL: Record<string, string> = {
  DIRECT_LENDING: 'Direct Lending',
  OPPORTUNISTIC_CREDIT: 'Opportunistic Credit',
  ASSET_BASED_FINANCE: 'Asset-Based Finance',
  SPECIAL_SITUATIONS: 'Special Situations',
  REAL_ESTATE_CREDIT: 'Real Estate Credit',
  PRIVATE_EQUITY: 'Private Equity',
};
const COLOR: Record<string, string> = {
  LOAN: '#0B5D73',
  DELAYED_DRAW_TERM_LOAN: '#4A84AE',
  REVOLVING_CREDIT: '#2F8F7A',
  SECOND_LIEN_LOAN: '#5663B4',
  MEZZANINE: '#B5517A',
  WARRANT: '#7452A6',
  PREFERRED_EQUITY: '#9A5B2E',
};

const COMMIT = `
  mutation CommitAllocation($dealId: ID!, $asOfDate: Date, $holds: [AllocationHoldInput!], $adjustments: [AllocationAdjustmentInput!]) {
    commitAllocation(dealId: $dealId, asOfDate: $asOfDate, holds: $holds, adjustments: $adjustments) {
      dealName allocated unallocated bookingMessage
      errors { message }
    }
  }
`;

const CONFIRM = `
  mutation ConfirmDealAllocation($dealId: ID!, $confirm: Boolean!, $asOfDate: Date) {
    confirmDealAllocation(dealId: $dealId, confirm: $confirm, asOfDate: $asOfDate) {
      stage confirmed summary
      errors { message }
    }
  }
`;

function millions(amount: number): string {
  const millionsValue = amount / 1_000_000;
  const digits = Math.abs(millionsValue) >= 100 ? 1 : 2;
  return `$${millionsValue.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}M`;
}

function plain(amount: number): string {
  return (amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function when(value?: string | null): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function isoDate(value?: string | null): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value.slice(0, 10);
  return new Date(parsed).toISOString().slice(0, 10);
}

function applySavedFact(preview: Preview, code: string, value: string): Preview {
  if (code === 'DEAL_DESCRIPTION') return { ...preview, description: value };
  if (code === 'DEAL_PRICING_SUMMARY') return { ...preview, pricing: value };
  if (code === 'DEAL_OID_PRICE') return { ...preview, oid: value };
  if (code === 'DEAL_MATURITY_DATE') return { ...preview, maturity: value };
  if (code === 'DEAL_TARGET_CLOSE_DATE') return { ...preview, closeDate: value };
  if (code === 'DEAL_LEVERAGE_SENIOR' || code === 'DEAL_LEVERAGE_TOTAL') {
    const parts = (preview.leverage || '').split('/').map((part) => part.replace(/x/gi, '').trim());
    if (code === 'DEAL_LEVERAGE_SENIOR') parts[0] = value;
    else parts[1] = value;
    return { ...preview, leverage: [parts[0], parts[1]].filter(Boolean).map((part) => `${part}x`).join(' / ') };
  }
  return preview;
}

function EditableValue({
  value,
  display,
  kind,
  label,
  bind = null,
  onSave,
}: {
  value: string;
  display?: string;
  kind: 'text' | 'number' | 'date';
  label: string;
  /** The attribute this value is stored on. Right-click opens its sources. */
  bind?: AttrBind | null;
  onSave: (value: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inspect = useInspectBind();
  useEffect(() => setDraft(value), [value]);
  if (!editing) {
    return (
      <button
        type="button"
        className={bind ? 'field-edit attr-inspectable' : 'field-edit'}
        data-attr={bind?.code}
        title={bind ? 'Right-click to view sources' : undefined}
        onClick={() => setEditing(true)}
        onContextMenu={bind ? (event) => inspect(event, bind, value) : undefined}
        aria-label={`Edit ${label}`}
      >
        {display || (kind === 'date' ? when(value) : value) || '—'}
      </button>
    );
  }
  return (
    <input
      autoFocus
      type={kind === 'date' ? 'date' : kind === 'number' ? 'number' : 'text'}
      step={kind === 'number' ? '0.1' : undefined}
      aria-label={label}
      value={kind === 'date' ? isoDate(draft) : draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => { setEditing(false); if (event.target.value !== value) void onSave(event.target.value); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') { setDraft(value); setEditing(false); }
      }}
    />
  );
}

const DEAL_TAB_KEYS = ['capital', 'capStructure', 'memo', 'compliance', 'syndicate', 'funding', 'closing', 'servicing', 'financials', 'performance', 'collateral', 'borrowingBase', 'narrative', ...RE_PANEL_KEYS, ...PE_PANEL_KEYS] as const;
type DealTabKey = typeof DEAL_TAB_KEYS[number];

export function AllocationBoard({ dealId, dealName }: { dealId: string; dealName?: string }) {
  const userKnowledge = useTemporalStore((state) => state.knowledgeDate);
  // A certified allocation reads at its certification: the As Of date and the
  // knowledge instant it was certified at. Every tab reads the same dates.
  const scope = useCertification({ processCode: ALLOCATION_PROCESS, subjectEntityId: dealId });
  // The client's rule for certifying an allocation, who saved the last change, and every saved version.
  const control = useCertificationControl({ processCode: ALLOCATION_PROCESS, subjectEntityId: dealId });
  const { asOfDate, knowledgeDate } = scope.dates;
  // Certified, in either view: the allocation cannot change until it is reopened.
  const locked = Boolean(scope.certification);
  // The client's rule may ask for a certification in force before Confirm allocation; the server refuses it otherwise.
  const needsCertification = Boolean(control.rule?.requiredToProceed && !scope.certification);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [holds, setHolds] = useState<Record<string, number>>({});
  const [baselineHolds, setBaselineHolds] = useState<Record<string, number>>({});
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  // The saved book's amounts, overrides and exclusions, as last read, so Restore saved can put them back.
  const [baselineAdjustments, setBaselineAdjustments] = useState<Adjustment[]>([]);
  const [seeded, setSeeded] = useState(false);
  const requestId = useRef(0);
  const [loading, setLoading] = useState(true);
  // An edit has been made and its preview is about to start: the engine's result is not on screen yet.
  const [queued, setQueued] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ fundId: string; trancheId: string; amount: string; reason: string; note: string; type: 'override' | 'exclude' } | null>(null);
  // The open tab is in the URL (?tab=compliance), so a reload or a shared link opens it.
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Retired private equity tabs: Cap table is Capital structure now, and Balance sheet's classes-at-book story is on Waterfall, so old links open those.
  const asked = searchParams.get('tab');
  const askedTab = asked === RETIRED_CAP_TABLE_KEY ? 'capStructure' : asked === RETIRED_BALANCE_SHEET_KEY ? 'pe_waterfall' : asked;
  const [tab, setOpenTab] = useState<DealTabKey>(askedTab && (DEAL_TAB_KEYS as readonly string[]).includes(askedTab) ? (askedTab as DealTabKey) : 'capital');
  const setTab = useCallback((next: DealTabKey) => {
    setOpenTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'capital') params.delete('tab'); else params.set('tab', next);
    const text = params.toString();
    // History API, not router.replace: Next keeps useSearchParams in sync without re-rendering the page on the server.
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);
  // Raised after each commit, so the saved allocation is scored again in the background.
  const [scoreVersion, setScoreVersion] = useState(0);
  const complianceScore = useDealComplianceScore({
    dealId,
    asOfDate,
    knowledgeDate: scope.pinned ? knowledgeDate : null,
    holds,
    adjustments,
    // The saved allocation is scored once the grid is up, and never holds it or the other tabs.
    // Edits are not scored: a Hypo run tests them, and a commit scores what was saved.
    enabled: scope.ready && seeded,
    version: scoreVersion,
  });
  const live = useLiveSurface('DEAL_PIPELINE', dealId);
  // The surface has answered, or failed and the fallback tabs stand in.
  const surfaceSettled = live.pages.length > 0 || Boolean(live.error);
  // A private equity deal (the surface qualified the PRIVATE_EQUITY experience): its Capital structure tab is the
  // company's cap table, drawn from the same run as the other private equity tabs, not the credit stack.
  const peDeal = useMemo(() => isPeDeal(live.pages.filter((page) => page.status === 'RENDERED').map((page) => page.panelKey)), [live.pages]);
  // Real estate tabs show only when the surface qualified them for this deal (the RE_CREDIT experience).
  // They load together and publish themselves.
  const reShown = useMemo(
    () => live.pages.map((page) => mountedPanel(page, DEAL_PANEL_KEYS)).filter((key): key is ReTabKey => Boolean(key) && RE_KEYS.has(key as string)),
    [live.pages],
  );
  // Private equity tabs likewise show only where the surface qualified them (the PRIVATE_EQUITY experience).
  const peShown = useMemo(
    () => live.pages.map((page) => mountedPanel(page, DEAL_PANEL_KEYS)).filter((key): key is PeDealTabKey => Boolean(key) && PE_KEYS.has(key as string)),
    [live.pages],
  );
  // Only the open tab loads; a tab stays mounted, hidden, once opened (docs/SURFACE_TABS.md).
  const warmed = useOpenedTabs(tab);
  // Every tab is published from the start, as not loaded (docs/SURFACE_TABS.md rule 4).
  // Each tab's own entry replaces its placeholder once it has loaded.
  const shownKeys = useMemo(() => {
    const open = live.pages.map((page) => mountedPanel(page, DEAL_PANEL_KEYS)).filter((key): key is string => Boolean(key));
    return (open.length ? open : FALLBACK_KEYS).filter((key) => key in DEAL_TAB_INFO);
  }, [live.pages]);
  usePublishTabs(useMemo(
    () => ({
      ...Object.fromEntries(shownKeys.map((key) => [key, { ...DEAL_TAB_INFO[key], data: null } satisfies TabPayload])),
      // Real estate and private equity tabs publish themselves once their load starts; until then, by name.
      ...Object.fromEntries(reShown.map((key) => [key, { ...RE_TAB_INFO[key], data: null } satisfies TabPayload])),
      ...Object.fromEntries(peShown.map((key) => [key, { ...PE_DEAL_TAB_INFO[key], data: null } satisfies TabPayload])),
    }),
    [peDeal, shownKeys, reShown, peShown],
  ));
  // A full before-and-after test of every rule is a Hypo run the user starts. It never saves the allocation.
  const hypo = useDealHypo({ dealId, asOfDate, holds, adjustments });
  // A cell the engine stopped at a compliance limit names that rule in capReason.
  // Any other cap (available capital) is not compliance headroom.
  const headroomRules = useMemo(() => headroomRulesOf(preview), [preview]);
  const heldBy = (cell: Cell) => heldByHeadroom(headroomRules, cell);
  // The allocation engine is running, or about to: amounts and the actions on them wait for its result.
  const running = loading || queued;
  /**
   * Each fund past its capacity, and by how much: past its available capital, or placing more than
   * the room under a compliance limit (overRoom, from the deal page's capacity reader). The cells
   * that put it there are its overrides in the tranches the limit counts, else every amount it has there.
   */
  const overs = useMemo(() => {
    const out = new Map<string, { by: number; why: string[]; cells: Set<string> }>();
    for (const row of preview?.rows || []) {
      const why: string[] = [];
      let by = 0;
      const counted = new Set<string>();
      if (row.total > row.availableCapital + 0.5) {
        by = row.total - row.availableCapital;
        why.push(`Available capital ${plain(row.availableCapital)}`);
        row.cells.forEach((cell) => counted.add(cell.trancheId));
      }
      for (const item of overRoom(standingsForFund(row.fundId, preview?.capacities || [], preview?.rows || []))) {
        by = Math.max(by, item.used - Math.max(0, item.reading.room));
        why.push(`${item.reading.ruleName}${item.reading.groupValue ? `, ${item.reading.groupValue}` : ''}: room ${plain(Math.max(0, item.reading.room))}`);
        item.reading.trancheIds.forEach((id) => counted.add(id));
      }
      if (!why.length) continue;
      const placed = row.cells.filter((cell) => counted.has(cell.trancheId) && cell.eligible && cell.amount > 0.5);
      const typed = placed.filter((cell) => cell.overridden);
      out.set(row.fundId, { by, why, cells: new Set((typed.length ? typed : placed).map((cell) => cell.trancheId)) });
    }
    return out;
  }, [preview]);
  const overHow = (row: Row): Derivation => {
    const over = overs.get(row.fundId);
    return {
      title: `${row.fundName}, over capacity`,
      value: plain(over?.by || 0),
      formula: 'The most this allocation places past one of the fund\'s limits: its total less its available capital, or what it places in the tranches a compliance limit counts less the room left under that limit. An override is kept as typed even past capacity; committing it would breach the limit.',
      rows: [
        { label: 'Total allocation', value: plain(row.total) },
        ...(over?.why || []).map((item) => ({ label: item, value: '' })),
      ],
    };
  };
  const complianceFunds = useMemo(() => (preview?.rows || []).map((row) => ({
    fundId: row.fundId,
    fundName: row.fundName,
    parentFundId: row.parentFundId,
    level: row.level,
  })), [preview]);
  useEffect(() => {
    if (live.pages.length === 0) return;
    const open = live.pages.filter((page) => mountedPanel(page, DEAL_PANEL_KEYS));
    if (!open.some((page) => mountedPanel(page, DEAL_PANEL_KEYS) === tab)) {
      const next = open[0];
      const key = next && mountedPanel(next, DEAL_PANEL_KEYS);
      if (key) setTab(key as typeof tab);
    }
  }, [live.pages, tab]);

  const skipSeededPreview = useRef(true);
  const load = useCallback(async (local: { holds: Record<string, number>; adjustments: Adjustment[] } | null) => {
    const id = ++requestId.current;
    setLoading(true);
    setQueued(false);
    const variables: Record<string, unknown> = { dealId, asOfDate, knowledgeDate: knowledgeDate || null };
    if (local) {
      variables.holds = Object.entries(local.holds).map(([trancheId, holdPct]) => ({ trancheId, holdPct }));
      variables.adjustments = local.adjustments.map((item) => ({
        fundId: item.fundId,
        trancheId: item.trancheId,
        type: item.type,
        amount: item.amount,
        reasonCode: item.reason,
        note: item.note,
        saved: item.saved,
      }));
    }
    const result = await graphqlQuery<{ previewAllocation: Preview }>(PREVIEW, variables, 'network-only');
    if (id !== requestId.current) return;
    const message = result.error?.message;
    const data = result.data?.previewAllocation;
    if (message || !data) {
      setError(message || 'Could not preview the allocation');
      setLoading(false);
      return;
    }
    setPreview(data);
    setError(data.errors?.[0]?.message || null);
    if (!local) {
      const nextHolds: Record<string, number> = {};
      for (const tranche of data.tranches) nextHolds[tranche.id] = tranche.holdPct;
      setHolds(nextHolds);
      setBaselineHolds(nextHolds);
      setAdjustments(data.adjustments || []);
      setBaselineAdjustments(data.adjustments || []);
      setExpanded(new Set(data.rows.filter((row) => row.level === 'PORTFOLIO').map((row) => row.fundId)));
      setSelected(data.rows[0]?.fundId || null);
      // Reading the saved book previewed it, so it needs no second preview.
      skipSeededPreview.current = true;
      setSeeded(true);
    }
    setLoading(false);
  }, [asOfDate, knowledgeDate, dealId]);

  const previewGate = useRef<string | null>(null);
  useEffect(() => {
    const key = `${dealId}|${asOfDate || ''}|${knowledgeDate || ''}`;
    if (previewGate.current === key) return;
    // Read the certification first, so the first preview reads at the right dates.
    if (!scope.ready) return;
    previewGate.current = key;
    void load(null);
  }, [load, dealId, asOfDate, knowledgeDate, scope.ready]);

  useEffect(() => {
    if (!seeded) return;
    // Reading the saved book already previewed it: on open, after a commit, or at new dates.
    // Previewing it again was a second full pass over the same funds.
    if (skipSeededPreview.current) {
      skipSeededPreview.current = false;
      return;
    }
    setQueued(true);
    const timer = window.setTimeout(() => { void load({ holds, adjustments }); }, 250);
    return () => window.clearTimeout(timer);
  }, [adjustments, holds, load, seeded]);

  const commit = async () => {
    if (locked) { setError(LOCKED); return; }
    setSaving(true);
    setNotice(null);
    const result = await graphqlMutation<{ commitAllocation: { bookingMessage?: string | null; errors: Array<{ message: string }> } }>(COMMIT, {
      dealId,
      asOfDate,
      holds: Object.entries(holds).map(([trancheId, holdPct]) => ({ trancheId, holdPct })),
      adjustments: adjustments.map((item) => ({
        fundId: item.fundId,
        trancheId: item.trancheId,
        type: item.type,
        amount: item.amount,
        reasonCode: item.reason,
        note: item.note,
        saved: item.saved,
      })),
    });
    const message = result.error?.message || result.data?.commitAllocation?.errors?.[0]?.message;
    setSaving(false);
    if (message) {
      setError(message);
      return;
    }
    setBaselineHolds({ ...holds });
    setScoreVersion((version) => version + 1);
    const booked = result.data?.commitAllocation?.bookingMessage;
    setNotice(booked ? `Allocation saved. ${booked}` : 'Allocation saved.');
    void control.refresh();
    // Read the saved book back, so what is on screen is what can be certified.
    void load(null);
  };

  // Confirming moves the deal to Closing and books each fund's saved amount into its position;
  // stepping back returns it to Allocation and takes those amounts back out.
  const confirmDeal = async (confirm: boolean) => {
    if (scope.pinned) { setError('This page shows the certified allocation. Switch to Current data to change the deal’s stage.'); return; }
    setSaving(true);
    setNotice(null);
    setError(null);
    const result = await graphqlMutation<{ confirmDealAllocation: { summary?: string | null; errors: Array<{ message: string }> } }>(CONFIRM, { dealId, confirm, asOfDate });
    const message = result.error?.message || result.data?.confirmDealAllocation?.errors?.[0]?.message;
    setSaving(false);
    if (message) { setError(message); return; }
    setScoreVersion((version) => version + 1);
    setNotice(result.data?.confirmDealAllocation?.summary || (confirm ? 'Allocation confirmed.' : 'Deal stepped back to Allocation.'));
    void load(null);
  };

  const applyGridAmount = (row: Row, trancheId: string, amount: number) => {
    if (!preview) return;
    if (locked) { setError(LOCKED); return; }
    setAdjustments((current) => adjustmentsForAmount(current, row, trancheId, amount));
    setError(null);
    setSelected(row.fundId);
  };

  // Re-run is the same engine pass: saved amounts are released, overrides and exclusions kept.
  const rerunAllocation = () => {
    if (locked) { setError(LOCKED); return; }
    setAdjustments((current) => current.filter((item) => !item.saved));
    setEdit(null);
    setError(null);
    setNotice('Allocation re-run. Overrides and exclusions were kept; every other amount was reallocated. Commit allocation to replace the saved one.');
  };

  // Restore puts the saved allocation back: its holds, amounts, overrides and exclusions.
  const restoreSaved = () => {
    if (locked) { setError(LOCKED); return; }
    setHolds({ ...baselineHolds });
    setAdjustments(baselineAdjustments);
    setEdit(null);
    setError(null);
    setNotice('Saved allocation restored. Nothing changed on screen is kept.');
  };

  // Clear wipes the slate: no saved amount, override or exclusion is kept.
  const clearAllocation = () => {
    if (locked) { setError(LOCKED); return; }
    setAdjustments([]);
    setEdit(null);
    setError(null);
    setNotice('Allocation cleared. Every override and exclusion was removed and the engine allocated from scratch. Commit allocation to replace the saved one.');
  };

  const title = preview?.dealName || dealName || 'Allocation';
  const strategyCode = preview?.strategy || '';
  const strategyName = STRATEGY_LABEL[strategyCode]
    || (strategyCode ? strategyCode.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase()) : '');
  useSurfaceNav([
    { label: 'Pipeline', href: '/s/deal-pipeline' },
    ...(strategyName ? [{
      label: strategyName,
      href: strategyCode ? `/s/deal-pipeline?strategy=${encodeURIComponent(strategyCode)}` : '/s/deal-pipeline',
    }] : []),
    { label: title },
  ]);
  const tranches = preview?.tranches || [];
  const holdsMatchBaseline = tranches.every((tranche) => (
    Math.abs((holds[tranche.id] ?? tranche.holdPct) - (baselineHolds[tranche.id] ?? tranche.holdPct)) < 1e-6
  ));
  // Only the saved book can be certified: no hold or amount changed on screen.
  const matchesSaved = holdsMatchBaseline && adjustments.every((item) => item.saved);
  const adjustmentKey = (list: Adjustment[]) => list
    .map((item) => `${item.fundId}|${item.trancheId}|${item.type}|${item.amount ?? ''}|${item.saved ? 1 : 0}`)
    .sort()
    .join(';');
  // What is on screen differs from the saved allocation.
  const differsFromSaved = !holdsMatchBaseline || adjustmentKey(adjustments) !== adjustmentKey(baselineAdjustments);
  // A deal never committed comes back with no saved amounts: the engine's proposal can be committed as it is.
  const hasSavedAllocation = baselineAdjustments.some((item) => item.saved);
  const canCommit = differsFromSaved || !hasSavedAllocation;
  // The score covers the saved allocation; say so while the grid has edits it does not include.
  const scoreView = { ...complianceScore, edited: differsFromSaved };
  const certifyAllocation = async () => {
    if (!preview) return;
    const blocked = certifyBlockedBy(userKnowledge);
    if (blocked) { setError(blocked); return; }
    if (!matchesSaved) { setError('Commit the allocation before certifying it.'); return; }
    if (control.certifyHeld) { setError(control.certifyHeld); return; }
    setSaving(true);
    setError(null);
    try {
      const made = await scope.certify(allocationFigures(preview));
      setNotice(made.version > 1
        ? `Allocation re-certified as version ${made.version}, As Of ${made.asOfDate}. This page now shows it as known now.`
        : 'Allocation certified. This page now shows it as known when certified.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not certify');
    } finally {
      setSaving(false);
      void control.refresh();
    }
  };
  const reopenAllocation = async (reason: string) => {
    setSaving(true);
    setError(null);
    try {
      await scope.reopen(reason);
      setNotice('Allocation reopened. It reads the same As Of date as known now and can be changed. Re-certifying keeps that As Of date.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not reopen');
    } finally {
      setSaving(false);
    }
  };
  const facility = preview?.facilitySize || 0;
  const blended = facility ? tranches.reduce((total, tranche) => total + tranche.size * (holds[tranche.id] ?? tranche.holdPct), 0) / facility : 0;
  const selectedRow = preview?.rows.find((row) => row.fundId === selected) || null;

  // Changing a hold is a request to recompute, so the saved amounts stop pinning the grid.
  const changeHolds = (update: (current: Record<string, number>) => Record<string, number>) => {
    if (locked) { setError(LOCKED); return; }
    setHolds(update);
    setAdjustments((current) => (current.some((item) => item.saved) ? current.filter((item) => !item.saved) : current));
  };

  const setAllHolds = (percent: number) => {
    changeHolds(() => Object.fromEntries(tranches.map((tranche) => [tranche.id, percent])));
  };

  const saveAttribute = async (code: string, value: string) => {
    // A pinned page shows what was known when certified. An edit made here would not appear on it.
    if (scope.pinned) { setError('This page shows the certified allocation. Switch to Current data to edit the deal.'); return; }
    const previous = preview;
    setPreview((current) => current ? applySavedFact(current, code, value) : current);
    setError(null);
    const result = await graphqlMutation<{ updateEntity: { errors: Array<{ message: string }> } }>(UPDATE_ENTITY_MUTATION, {
      input: { id: dealId, attributes: { [code]: value }, asOfDate },
    });
    const message = result.error?.message || result.data?.updateEntity?.errors?.[0]?.message;
    if (message) {
      setPreview(previous);
      setError(message);
    }
  };

  const leverageParts = (preview?.leverage || '').split('/').map((part) => part.replace(/x/gi, '').trim());
  const tabLabel = ({
    capital: 'Allocation',
    capStructure: 'Capital structure',
    memo: 'IC memo',
    compliance: 'Compliance',
    syndicate: 'Syndicate',
    closing: 'Closing',
    servicing: 'Servicing',
    financials: 'Financials',
    performance: 'Performance',
    collateral: 'Collateral',
    borrowingBase: 'Borrowing base',
  } as Record<string, string>)[tab] || (RE_KEYS.has(tab) ? RE_TAB_INFO[tab as ReTabKey].label : PE_KEYS.has(tab) ? PE_DEAL_TAB_INFO[tab as PeDealTabKey].label : tab);
  // The stage is read on its own, at As Of and as known at Known, and again when the board's stage changes.
  const dealStage = useDealStage(dealId, asOfDate, knowledgeDate, preview?.stage);
  const stageControl = useDealStageControl({
    dealId,
    dealName: title,
    asOfDate,
    knowledgeDate,
    pinned: scope.pinned,
    reading: dealStage.reading,
    loadError: dealStage.error,
    onMoved: (message, bookingError) => {
      setNotice(message);
      setError(bookingError || null);
      setScoreVersion((version) => version + 1);
      void load(null);
      void dealStage.reload();
    },
  });
  usePublishViewContext({
    activity: 'viewing',
    kind: 'deal',
    label: title,
    summary: tabLabel,
    id: dealId,
    domainCode: 'DEAL',
    entityId: dealId,
    snapshot: {
      tab: tabLabel,
      stage: preview?.stage || null,
      stageDetail: dealStageSnapshot(dealStage.reading),
      strategy: strategyName || preview?.strategy || null,
      description: preview?.description || null,
      borrower: preview?.borrower || null,
      sponsor: preview?.sponsor || null,
      pricing: preview?.pricing || null,
      oid: preview?.oid || null,
      leverage: preview?.leverage || null,
      maturity: preview?.maturity || null,
      closeDate: preview?.closeDate || null,
      facilitySize: preview?.facilitySize ?? null,
      targetHold: preview?.targetHold ?? null,
      allocated: preview?.allocated ?? null,
      unallocated: preview?.unallocated ?? null,
    },
  });
  usePublishTab('capital', useMemo(
    () => allocationTab({
      preview, holds, board: complianceScore.board, funds: complianceFunds, certification: scope.certification, pinned: scope.pinned,
      control: control.rule ? { rule: control.rule, saved: savedVersions(control.changes, scope.versions) } : null,
    }),
    [preview, holds, complianceScore.board, complianceFunds, scope.certification, scope.pinned, control.rule, control.changes, scope.versions],
  ));
  const dealBind = (code: string, name: string) => attrBind(dealId, 'DEAL', code, name, title);
  const trancheBind = (tranche: Tranche, code: string, name: string) => attrBind(tranche.id, 'DEAL_TRANCHE', code, name, tranche.name);
  const holdOf = (tranche: Tranche) => holds[tranche.id] ?? tranche.holdPct;
  const holdBind = (tranche: Tranche) => trancheBind(tranche, 'TRANCHE_HOLD_PCT', 'Our Hold');
  const bookings = (preview?.bookings || []).filter((item) => Math.abs(item.amount) >= 0.5);
  const bookedTotal = bookings.reduce((total, item) => total + item.amount, 0);
  const bookedSince = bookings.map((item) => item.since || '').filter(Boolean).sort()[0] || null;
  const bookedHow = (): Derivation => ({
    title: 'Booked into positions',
    value: millions(bookedTotal),
    formula: preview?.confirmed
      ? 'Each fund’s saved amount in each tranche, booked into its real position in the tranche’s security when the deal reached Closing, added up. Stepping back to Allocation takes it back out. The deal’s headroom is read with these amounts backed out, so they are not counted twice.'
      : 'Amounts still in the funds’ positions from when the deal was confirmed. Saving the allocation again takes them back out.',
    rows: bookings.slice(0, 12).map((item) => ({
      label: preview?.rows.find((row) => row.fundId === item.fundId)?.fundName || item.fundId,
      sub: tranches.find((tranche) => tranche.id === item.trancheId)?.name,
      value: plain(item.amount),
      bind: attrBind(item.proposalId, 'POSITION', 'POSITION_BOOKED_AMOUNT', 'Booked Amount'),
    })),
    more: Math.max(0, bookings.length - 12),
  });
  const blendedHow = (): Derivation => ({
    title: 'Our hold, blended across tranches',
    value: `${Math.round(blended)}%`,
    formula: `Each tranche's size times our hold of it, added up, over the facility of ${millions(facility)}. Changes not yet committed are included. Drag to set every tranche at once.`,
    rows: tranches.map((tranche) => ({ label: tranche.label || tranche.name, sub: `${millions(tranche.size)} tranche`, value: `${holdOf(tranche).toFixed(1)}%`, bind: holdBind(tranche) })),
  });
  const targetHow = (tranche: Tranche): Derivation => ({
    title: `Our hold of the ${tranche.name}`,
    value: millions(tranche.size * holdOf(tranche) / 100),
    formula: `The tranche size of ${millions(tranche.size)} times our hold of ${holdOf(tranche).toFixed(1)}%. Type or drag here to set the hold.`,
    rows: [
      { label: 'Tranche size', value: millions(tranche.size), bind: trancheBind(tranche, 'TRANCHE_SIZE', 'Tranche Size') },
      { label: 'Our hold', value: `${holdOf(tranche).toFixed(1)}%`, bind: holdBind(tranche) },
    ],
  });
  const cellHow = (row: Row, cell: Cell): Derivation => {
    const tranche = tranches.find((item) => item.id === cell.trancheId);
    const name = tranche?.label || tranche?.name || 'tranche';
    const peers = row.level === 'PORTFOLIO' ? 'portfolios' : 'sub-portfolios';
    return {
      title: `${row.fundName}, ${name}`,
      value: plain(cell.amount),
      formula: cell.overridden
        ? `A manual override${cell.reasonCode ? ` (${cell.reasonCode})` : ''}. The engine would place ${plain(cell.systemAmount)}; the difference is spread across the other eligible ${peers}.`
        : Math.abs(cell.amount - cell.systemAmount) > 1
          ? `The saved allocation. Run fresh, the engine would place ${plain(cell.systemAmount)}; re-run the allocation or change any amount to release it.`
        : cell.capReason
          ? `The engine's share of our hold, capped by ${cell.capReason}. Uncapped, our hold is spread across the eligible ${peers} in proportion to available capital.`
          : `Our hold of the ${name} spread across the eligible ${peers} in proportion to available capital. Type an amount to override it.`,
      rows: [
        ...(tranche ? [{ label: `Our hold of the ${name}`, value: plain(tranche.targetAmount), bind: holdBind(tranche) }] : []),
        { label: `${row.fundName} available capital`, value: plain(row.availableCapital), bind: attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName) },
        { label: 'Engine amount', value: plain(cell.systemAmount) },
      ],
    };
  };
  const rowTotalHow = (row: Row): Derivation => ({
    title: `${row.fundName}, total allocation`,
    value: plain(row.total),
    formula: `${row.fundName}'s amount in each tranche, added up${facility ? `. It is ${(row.total / facility * 100).toFixed(1)}% of the ${millions(facility)} facility` : ''}.`,
    rows: row.cells.filter((cell) => cell.eligible).map((cell) => ({ label: tranches.find((item) => item.id === cell.trancheId)?.name || 'Tranche', value: plain(cell.amount) })),
  });
  const footHow = (kind: 'allocated' | 'target' | 'unallocated', tranche: Tranche | null): Derivation => {
    const portfolios = (preview?.rows || []).filter((row) => row.level === 'PORTFOLIO');
    const amountIn = (row: Row) => (tranche ? row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0 : row.total);
    const allocatedValue = tranche ? tranche.allocated : preview?.allocated || 0;
    const targetValue = tranche ? tranche.targetAmount : preview?.targetHold || 0;
    const what = tranche ? `the ${tranche.name}` : 'every tranche';
    if (kind === 'target') {
      return {
        title: `Target hold, ${tranche ? tranche.name : 'all tranches'}`,
        value: plain(targetValue),
        formula: tranche ? 'The tranche size times our hold of it.' : 'Each tranche\'s size times our hold of it, added up.',
        rows: (tranche ? [tranche] : tranches).map((item) => ({ label: item.label || item.name, sub: `${millions(item.size)} at ${holdOf(item).toFixed(1)}%`, value: plain(item.targetAmount), bind: holdBind(item) })),
      };
    }
    if (kind === 'unallocated') {
      return {
        title: `Unallocated, ${tranche ? tranche.name : 'all tranches'}`,
        value: plain(targetValue - allocatedValue),
        formula: `Our target hold of ${what} less what the portfolios are allocated.`,
        rows: [{ label: 'Target hold', value: plain(targetValue) }, { label: 'Allocated', value: plain(allocatedValue) }],
      };
    }
    return {
      title: `Allocated, ${tranche ? tranche.name : 'all tranches'}`,
      value: plain(allocatedValue),
      formula: `Each portfolio's amount in ${what}, added up. Sub-portfolios sum to their portfolio and are not counted again.`,
      rows: portfolios.slice(0, 12).map((row) => ({ label: row.fundName, value: plain(amountIn(row)) })),
      more: Math.max(0, portfolios.length - 12),
    };
  };

  return (
    <SurfaceDatesProvider value={scope.dates}>
    <>
    <div className="da">
      <div className="da-stick">
        <header className="da-ribbon deal-ribbon">
          <div className="da-title">
            <div className="dstage">
              {stageControl.chip}
              {stageControl.panel}
            </div>
            <h1><Link href={recordViewHref('DEAL', dealId)}>{title}</Link></h1>
            <p>
              <EditableValue label="Description" kind="text" bind={dealBind('DEAL_DESCRIPTION', 'Description')} value={preview?.description || ''} onSave={(value) => saveAttribute('DEAL_DESCRIPTION', value)} />
            </p>
            {stageControl.track}
          </div>
          <div className="da-facts">
            <div className="da-fact big"><span>Total facility</span><strong><InspectValue bind={dealBind('DEAL_FACILITY_SIZE', 'Facility Size')} value={facility}>{millions(facility)}</InspectValue></strong></div>
            <div className="da-fact">
              <span>Borrower</span>
              <strong>{preview?.borrowerId ? <Link href={`${domainHref('ISSUER')}/${preview.borrowerId}`}>{preview.borrower}</Link> : '—'}</strong>
            </div>
            <div className="da-fact">
              <span>Sponsor</span>
              <strong>{preview?.sponsorId ? <Link href={`${domainHref('SPONSOR')}/${preview.sponsorId}`}>{preview.sponsor}</Link> : '—'}</strong>
            </div>
            <div className="da-fact">
              <span>Pricing</span>
              <strong><EditableValue label="Pricing" kind="text" bind={dealBind('DEAL_PRICING_SUMMARY', 'Pricing')} value={preview?.pricing || ''} onSave={(value) => saveAttribute('DEAL_PRICING_SUMMARY', value)} /></strong>
            </div>
            <div className="da-fact">
              <span>OID</span>
              <strong><EditableValue label="OID" kind="number" bind={dealBind('DEAL_OID_PRICE', 'OID Price')} value={preview?.oid || ''} onSave={(value) => saveAttribute('DEAL_OID_PRICE', value)} /></strong>
            </div>
            <div className="da-fact">
              <span>Leverage (senior / total)</span>
              <strong className="da-pair">
                <EditableValue label="Senior leverage" kind="number" bind={dealBind('DEAL_LEVERAGE_SENIOR', 'Senior Leverage')} value={leverageParts[0] || ''} display={leverageParts[0] ? `${leverageParts[0]}x` : ''} onSave={(value) => saveAttribute('DEAL_LEVERAGE_SENIOR', value)} />
                <span>/</span>
                <EditableValue label="Total leverage" kind="number" bind={dealBind('DEAL_LEVERAGE_TOTAL', 'Total Leverage')} value={leverageParts[1] || ''} display={leverageParts[1] ? `${leverageParts[1]}x` : ''} onSave={(value) => saveAttribute('DEAL_LEVERAGE_TOTAL', value)} />
              </strong>
            </div>
            <div className="da-fact">
              <span>Maturity</span>
              <strong><EditableValue label="Maturity" kind="date" bind={dealBind('DEAL_MATURITY_DATE', 'Maturity Date')} value={preview?.maturity || ''} onSave={(value) => saveAttribute('DEAL_MATURITY_DATE', value)} /></strong>
            </div>
            <div className="da-fact">
              <span>Close</span>
              <strong><EditableValue label="Close" kind="date" bind={dealBind('DEAL_TARGET_CLOSE_DATE', 'Target Close Date')} value={preview?.closeDate || ''} onSave={(value) => saveAttribute('DEAL_TARGET_CLOSE_DATE', value)} /></strong>
            </div>
          </div>
          <div className="da-holdbox">
            <div className="da-holdtop"><span>Our hold, blended across tranches</span><b><Derived name="Blended hold" how={blendedHow}>{Math.round(blended)}%</Derived></b></div>
            <Derived name="Blended hold" how={blendedHow} className="da-rangewrap"><input type="range" min={0} max={100} value={Math.round(blended)} aria-label="Set our hold for every tranche" onChange={(event) => setAllHolds(Number(event.target.value))} /></Derived>
            <p>Drag to set every tranche at once. Set each tranche on its own in the cards below.</p>
            <div className="da-bar"><i style={{ width: `${facility && preview ? Math.min(100, preview.allocated / preview.targetHold * 100) : 0}%` }} /></div>
            <p>{preview ? `Allocated ${millions(preview.allocated)} of ${millions(preview.targetHold)}` : ''}</p>
            {preview && (preview.confirmed || bookedTotal >= 0.5) && (
              <p>{!preview.confirmed ? 'Still booked into positions ' : bookedTotal >= 0.5 ? 'Confirmed: booked into positions ' : 'Confirmed, booked into positions so far '}<Derived name="Booked into positions" how={bookedHow}>{millions(bookedTotal)}</Derived>{bookedSince ? ` since ${when(bookedSince)}` : ''}</p>
            )}
          </div>
        </header>
        <div className="da-tabs" role="tablist">
          {shownPages(live.pages.length > 0 ? live.pages : surfaceSettled ? FALLBACK_PAGES : FALLBACK_PAGES.slice(0, 1), DEAL_PANEL_KEYS).map((page) => {
            const key = mountedPanel(page, DEAL_PANEL_KEYS);
            return (
              <button
                key={page.slotCode}
                type="button"
                className={tab === key ? 'on' : ''}
                onClick={() => { if (key) setTab(key as typeof tab); }}
              >
                {page.slotName}
              </button>
            );
          })}
        </div>
      </div>

      {error && <div className="xp-error">{error}</div>}
      {notice && <p className="da-note">{notice}</p>}
      {scope.ready && <CertifiedBanner scope={scope} figures={preview && !loading ? allocationFigures(preview) : null} />}
      {loading && !preview && <div className="xp-empty">Loading allocation…</div>}

      {warmed.has('memo') && (
        <div hidden={tab !== 'memo'}>
          <IcMemo
            dealId={dealId}
            asOfDate={asOfDate}
            preview={preview}
            onOpenCapital={() => setTab('capital')}
            onChanged={() => { void load({ holds, adjustments }); }}
          />
        </div>
      )}

      {warmed.has('capStructure') && preview && surfaceSettled && (
        <div hidden={tab !== 'capStructure'}>
          <DealCapitalStructure
            dealId={dealId}
            dealName={title}
            borrowerId={preview.borrowerId}
            borrowerName={preview.borrower}
            tranches={preview.tranches}
            holds={holds}
            peDeal={peDeal}
          />
        </div>
      )}

      {warmed.has('syndicate') && preview && (
        <div hidden={tab !== 'syndicate'}>
          <DealSyndicate
            dealId={dealId}
            stage={preview.stage}
            tranches={preview.tranches}
            rows={preview.rows}
          />
        </div>
      )}

      {warmed.has('funding') && preview && (
        <div hidden={tab !== 'funding'}>
          <DealFunding
            dealId={dealId}
            closeDate={preview.closeDate}
            fundIds={preview.rows.flatMap((row) => [row.fundId, row.parentFundId ?? '']).filter(Boolean)}
          />
        </div>
      )}

      {warmed.has('closing') && preview && (
        <div hidden={tab !== 'closing'}>
          <DealClosing
            dealId={dealId}
            closeDate={preview.closeDate}
            onOpenTab={setTab}
          />
        </div>
      )}

      {warmed.has('servicing') && preview && (
        <div hidden={tab !== 'servicing'}>
          <DealServicing
            dealId={dealId}
            stage={preview.stage}
            closeDate={preview.closeDate}
            tranches={preview.tranches}
            rows={preview.rows}
          />
        </div>
      )}

      {warmed.has('collateral') && preview && (
        <div hidden={tab !== 'collateral'}>
          <DealCollateral dealId={dealId} dealName={title} />
        </div>
      )}

      {warmed.has('borrowingBase') && preview && (
        <div hidden={tab !== 'borrowingBase'}>
          <DealBorrowingBase dealId={dealId} dealName={title} />
        </div>
      )}

      {warmed.has('financials') && preview && (
        <div hidden={tab !== 'financials'}>
          <DealFinancials borrowerId={preview.borrowerId} borrowerName={preview.borrower} />
        </div>
      )}

      {warmed.has('performance') && preview && (
        <div hidden={tab !== 'performance'}>
          <DealPerformance
            dealId={dealId}
            borrowerName={preview.borrower}
            stage={preview.stage}
            closeDate={preview.closeDate}
            oid={preview.oid}
            tranches={preview.tranches}
            rows={preview.rows}
          />
        </div>
      )}

      {warmed.has('compliance') && preview && (
        <div hidden={tab !== 'compliance'}>
          <DealCompliance
            dealId={dealId}
            asOfDate={asOfDate}
            holds={holds}
            adjustments={adjustments}
            funds={complianceFunds}
            score={scoreView}
            onRescore={() => setScoreVersion((version) => version + 1)}
            hypoRun={hypoTabData(hypo, complianceFunds)}
            hypoHowToRead={HYPO_HOW_TO_READ}
          />
          <DealHypoPanel funds={complianceFunds} hypo={hypo} />
        </div>
      )}

      {warmed.has('narrative') && (
        <div hidden={tab !== 'narrative'}>
          <EntityNarratives entityId={dealId} domainCode="DEAL" recordName={title} />
        </div>
      )}

      {/* Real estate and private equity tabs share one load each: it starts when one of them is first opened. */}
      {reShown.some((key) => warmed.has(key)) && (
        <RealEstateCredit dealId={dealId} dealName={preview?.dealName || dealName} tab={tab} shown={reShown} />
      )}

      {peDeal && peShown.some((key) => warmed.has(key)) && (
        <PrivateEquityDeal dealId={dealId} dealName={preview?.dealName || dealName} tab={tab} shown={peShown} />
      )}

      {tab === 'capital' && preview && (
        <>
          <section className="da-sec">
            <div className="da-sechead">
              <h2>Tranches</h2>
              <p>The tranches we are allocating, in order of seniority. The whole cap stack, with leverage and attachment points, is on the Capital structure tab. A striped segment is unfunded at close and drawn on demand.</p>
            </div>
            <div className="da-axis"><span>Most senior</span><span>Least senior</span></div>
            <div className="da-stack">
              {tranches.map((tranche) => {
                const segment = (
                  <>
                    <b>{tranche.label || tranche.name}</b>
                    <span><Bound bind={trancheBind(tranche, 'TRANCHE_SIZE', 'Tranche Size')} value={String(tranche.size)}>{millions(tranche.size)}</Bound>{tranche.equityLinked ? ', Equity-linked' : ''}</span>
                  </>
                );
                return tranche.securityId ? (
                  <Link key={tranche.id} href={`${domainHref('SECURITY')}/${tranche.securityId}`} className={`da-seg ${tranche.unfunded ? 'unf' : ''}`} style={{ flex: `${segmentWeight(tranche.size, tranches)} 1 0`, background: COLOR[tranche.instrumentType] || '#0B5D73' }}>
                    {segment}
                  </Link>
                ) : (
                  <div key={tranche.id} className={`da-seg ${tranche.unfunded ? 'unf' : ''}`} style={{ flex: `${segmentWeight(tranche.size, tranches)} 1 0`, background: COLOR[tranche.instrumentType] || '#0B5D73' }}>
                    {segment}
                  </div>
                );
              })}
            </div>
            <div className="da-cards">
              {tranches.map((tranche) => {
                const hold = holds[tranche.id] ?? tranche.holdPct;
                const target = tranche.size * hold / 100;
                const placed = preview.rows.filter((row) => row.level === 'PORTFOLIO' && (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0) > 1000).length;
                return (
                  <article key={tranche.id} className="da-card" style={{ borderTopColor: COLOR[tranche.instrumentType] || '#0B5D73' }}>
                    <div className="da-cardhead">
                      <h3>{tranche.securityId ? <Link href={`${domainHref('SECURITY')}/${tranche.securityId}`}>{tranche.name}</Link> : tranche.name}</h3>
                      <span className="da-rank">{tranche.equityLinked ? 'Equity-linked, junior to all debt' : '1st lien senior secured'}</span>
                      <span className="da-size"><InspectValue bind={trancheBind(tranche, 'TRANCHE_SIZE', 'Tranche Size')} value={tranche.size}>{millions(tranche.size)}</InspectValue> <small>{tranche.status}</small></span>
                    </div>
                    <dl>
                      {tranche.pricing && <><dt>Pricing</dt><dd><InspectValue bind={trancheBind(tranche, 'TRANCHE_PRICING', 'Pricing')} value={tranche.pricing}>{tranche.pricing}</InspectValue></dd></>}
                      {tranche.tickingFee && <><dt>Ticking fee</dt><dd><InspectValue bind={trancheBind(tranche, 'TRANCHE_TICKING_FEE_PCT', 'Ticking Fee')} value={tranche.tickingFee}>{tranche.tickingFee}</InspectValue></dd></>}
                      {tranche.coverage && <><dt>Coverage</dt><dd><InspectValue bind={trancheBind(tranche, 'TRANCHE_WARRANT_COVERAGE_PCT', 'Warrant Coverage')} value={tranche.coverage}>{tranche.coverage}</InspectValue></dd></>}
                      {tranche.callProtection && <><dt>Call protection</dt><dd><InspectValue bind={trancheBind(tranche, 'TRANCHE_CALL_PROTECTION', 'Call Protection')} value={tranche.callProtection}>{tranche.callProtection}</InspectValue></dd></>}
                    </dl>
                    <div className="da-holdblock">
                    <div className="da-holdrow">
                      <label>
                        Our hold
                        <span><Derived name={`Our hold of the ${tranche.name}`} how={() => targetHow(tranche)}><input type="number" min={0} max={tranche.size / 1_000_000} step={0.25} value={(target / 1_000_000).toFixed(2)} onChange={(event) => {
                          const next = Number(event.target.value);
                          if (Number.isFinite(next)) changeHolds((current) => ({ ...current, [tranche.id]: Math.min(100, Math.max(0, next * 1_000_000 / tranche.size * 100)) }));
                        }} /></Derived> $M</span>
                      </label>
                      <Bound bind={holdBind(tranche)} value={String(hold)}><input type="range" min={0} max={100} value={Math.round(hold)} aria-label={`Our hold of the ${tranche.name}`} onChange={(event) => changeHolds((current) => ({ ...current, [tranche.id]: Number(event.target.value) }))} /></Bound>
                    </div>
                    <div className="da-bar"><i style={{ width: `${tranche.targetAmount ? Math.min(100, tranche.allocated / tranche.targetAmount * 100) : 0}%`, background: COLOR[tranche.instrumentType] || '#0B5D73' }} /></div>
                    <div className="da-cardmeta">
                      <span>{hold.toFixed(0)}% of tranche, {millions(tranche.allocated)} placed across {placed} portfolios</span>
                      <span>{tranche.targetAmount ? `${Math.round(tranche.allocated / tranche.targetAmount * 100)}% allocated` : ''}</span>
                    </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="da-sec">
            <div className="da-sechead">
              <div>
                <h2>Allocation grid</h2>
                <p>The allocation engine caps each fund at the lowest capacity of the compliance rules this security would worsen, and spreads the rest of that tranche across the other eligible portfolios.</p>
              </div>
              <div className="page-actions">
                <EngineRunning running={running} />
                <button type="button" className="btn" onClick={() => setExpanded(new Set(preview.rows.filter((row) => row.level === 'PORTFOLIO').map((row) => row.fundId)))}>Expand all</button>
                <button type="button" className="btn" onClick={() => setExpanded(new Set())}>Collapse all</button>
                <button type="button" className="btn" disabled={locked || running || !differsFromSaved} title="Put back the saved allocation: its holds, amounts, overrides and exclusions" onClick={restoreSaved}>Restore saved</button>
                <button type="button" className="btn" disabled={locked || running} title="Run the engine again, keeping every override and exclusion" onClick={rerunAllocation}>Re-run allocation</button>
                <button type="button" className="btn" disabled={locked || running || !adjustments.length} title="Remove every override and exclusion and allocate from scratch" onClick={clearAllocation}>Clear allocation</button>
                {locked ? (
                  <ReopenButton label="Reopen allocation" disabled={saving || !scope.ready} onReopen={reopenAllocation} />
                ) : (
                  <>
                    <button type="button" className="btn btn-primary" disabled={saving || running || !scope.ready || !canCommit} title={running ? 'Wait for the allocation engine to finish' : canCommit ? undefined : 'Nothing to commit: the grid shows the saved allocation'} onClick={() => { void commit(); }}>{saving ? 'Saving…' : 'Commit allocation'}</button>
                    <button
                      type="button"
                      className="btn"
                      disabled={saving || !scope.ready || !matchesSaved || running || Boolean(control.certifyHeld)}
                      title={!matchesSaved ? 'Commit the allocation before certifying it.' : control.certifyHeld || 'Fix this allocation as known now. The page will keep showing it however the data changes.'}
                      onClick={() => { void certifyAllocation(); }}
                    >{scope.reopened ? `Re-certify as of ${scope.reopened.asOfDate}` : 'Certify allocation'}</button>
                  </>
                )}
                {preview.confirmed && bookedTotal < 0.5 && (
                  <button
                    type="button"
                    className="btn"
                    disabled={saving || running || !scope.ready || scope.pinned || !hasSavedAllocation || differsFromSaved}
                    title={scope.pinned ? 'Switch to Current data to book the allocation'
                      : !hasSavedAllocation || differsFromSaved ? 'Commit the allocation before booking it.'
                        : 'The deal is at Closing or Funded and nothing is booked yet. Book each fund’s saved amount into its position; a fund whose position already holds the deal is left as it is.'}
                    onClick={() => { void confirmDeal(true); }}
                  >Book into positions</button>
                )}
                {preview.confirmed ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={saving || running || !scope.ready || scope.pinned}
                    title={scope.pinned ? 'Switch to Current data to change the deal’s stage' : 'Move the deal back to Allocation. The amounts booked into the funds’ positions are taken back out.'}
                    onClick={() => { void confirmDeal(false); }}
                  >Step back to Allocation</button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={saving || running || !scope.ready || scope.pinned || !hasSavedAllocation || differsFromSaved || needsCertification}
                    title={scope.pinned ? 'Switch to Current data to change the deal’s stage'
                      : !hasSavedAllocation || differsFromSaved ? 'Commit the allocation before confirming it.'
                        : needsCertification ? `Your firm asks for a certification before confirming. Certify the allocation first.${control.rule?.secondPerson ? ' A second person certifies it.' : ''}`
                        : 'Move the deal to Closing and book each fund’s saved amount into its position: the position is created when the fund holds none, and the amount added when it does.'}
                    onClick={() => { void confirmDeal(true); }}
                  >Confirm allocation</button>
                )}
              </div>
            </div>
            {/* Outside .da-main: that is a two-column grid (the grid, then the panel). */}
            {preview.rows.some((row) => row.cells.some((cell) => cell.eligible && heldBy(cell))) && (
              <p className="da-gridkey"><i aria-hidden="true" /> Held by headroom: the engine stopped this amount at the room left under a compliance limit. Hover a cell for the rule.</p>
            )}
            {overs.size > 0 && (
              <p className="da-gridkey"><i className="over" aria-hidden="true" /> Over capacity: the fund takes more than its available capital or the room under a compliance limit, usually from an override. Right-click the total for which limit.</p>
            )}
            <div className="da-main">
              <div className={`da-gridwrap${running ? ' running' : ''}`} aria-busy={running}>
                <table className="da-grid">
                  <thead>
                    <tr>
                      <th rowSpan={2}>Portfolio</th>
                      <th rowSpan={2} className="num">Available capital</th>
                      {tranches.map((tranche) => (
                        <th key={tranche.id} className="num da-tcol" style={{ borderTopColor: COLOR[tranche.instrumentType] || '#0B5D73' }}>
                          <span>{tranche.label || tranche.name}</span>
                          <span className="da-colhold">
                            <Derived name={`Our hold of the ${tranche.name}`} how={() => targetHow(tranche)}><input type="number" min={0} step={0.25} value={((tranche.size * (holds[tranche.id] ?? tranche.holdPct) / 100) / 1_000_000).toFixed(2)} aria-label={`Our hold of the ${tranche.name}`} onChange={(event) => {
                              const next = Number(event.target.value);
                              if (Number.isFinite(next)) changeHolds((current) => ({ ...current, [tranche.id]: Math.min(100, next * 1_000_000 / tranche.size * 100) }));
                            }} /></Derived>
                            of {plain(tranche.size)}
                          </span>
                          <Bound bind={holdBind(tranche)} value={String(holds[tranche.id] ?? tranche.holdPct)}><input type="range" min={0} max={100} value={Math.round(holds[tranche.id] ?? tranche.holdPct)} aria-label={`Our hold of the ${tranche.name}, percent`} onChange={(event) => changeHolds((current) => ({ ...current, [tranche.id]: Number(event.target.value) }))} /></Bound>
                        </th>
                      ))}
                      <th rowSpan={2} className="num">Total allocation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => {
                      if (row.level === 'SLEEVE' && row.parentFundId && !expanded.has(row.parentFundId)) return null;
                      const sleeves = preview.rows.filter((item) => item.parentFundId === row.fundId).length;
                      return (
                        <tr key={row.fundId} className={`${row.level === 'PORTFOLIO' ? 'par' : 'sub'} ${selected === row.fundId ? 'sel' : ''}`} onClick={() => { setSelected(row.fundId); setEdit(null); }}>
                          <td>
                            <div className="da-name">
                            {row.level === 'PORTFOLIO' && (
                              <button type="button" className="da-caret" aria-expanded={expanded.has(row.fundId)} onClick={(event) => {
                                event.stopPropagation();
                                setExpanded((current) => {
                                  const next = new Set(current);
                                  if (next.has(row.fundId)) next.delete(row.fundId); else next.add(row.fundId);
                                  return next;
                                });
                              }}>{expanded.has(row.fundId) ? '▾' : '▸'}</button>
                            )}
                            <span>
                              <b><Link href={`${domainHref('FUND')}/${row.fundId}`} onClick={(event) => event.stopPropagation()}>{row.fundName}</Link></b>
                              <small>{row.level === 'PORTFOLIO' ? `${sleeves} sub-portfolios` : <InspectValue bind={attrBind(row.fundId, 'FUND', 'NAV', 'NAV', row.fundName)} value={row.nav}>{`NAV ${millions(row.nav)}`}</InspectValue>}</small>
                            </span>
                            </div>
                          </td>
                          <td className="num"><b><InspectValue bind={attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName)} value={row.availableCapital}>{plain(row.availableCapital)}</InspectValue></b><small>{row.availableCapital ? `${Math.round(row.total / row.availableCapital * 100)}% used` : ''}</small></td>
                          {row.cells.map((cell) => (
                            <td key={cell.trancheId} className={`num ${cell.eligible ? 'act' : 'na'} ${overs.get(row.fundId)?.cells.has(cell.trancheId) ? 'over' : cell.overridden ? 'ovr' : ''} ${cell.imbalance ? 'mismatch' : ''} ${cell.eligible && heldBy(cell) ? 'held' : ''}`} title={cell.eligible && heldBy(cell) ? `Held at the room left under ${heldBy(cell)}` : undefined} onClick={() => setSelected(row.fundId)}>
                              {cell.eligible ? (
                                <>
                                  <Derived name={`${row.fundName} allocation`} how={() => cellHow(row, cell)}>
                                    <AmountEdit
                                      amount={cell.amount}
                                      disabled={running || locked}
                                      label={`${row.fundName} ${tranches.find((tranche) => tranche.id === cell.trancheId)?.name || 'tranche'} allocation`}
                                      onCommit={(next) => applyGridAmount(row, cell.trancheId, next)}
                                    />
                                  </Derived>
                                  <small>{cell.imbalance ? 'Children do not sum to this amount' : cell.overridden ? `Override ${cell.reasonCode || ''}` : heldBy(cell) ? 'Held by headroom' : `${preview.targetHold ? (cell.amount / (tranches.find((tranche) => tranche.id === cell.trancheId)?.targetAmount || 1) * 100).toFixed(1) : 0}% of hold`}</small>
                                </>
                              ) : (
                                <span className="da-natag" title={cell.exclusionText || undefined}>{ineligibleLabel(cell.exclusionKind)}</span>
                              )}
                            </td>
                          ))}
                          <td className={`num${overs.has(row.fundId) ? ' over' : ''}`}><b><Derived name={`${row.fundName} total`} how={() => rowTotalHow(row)}>{plain(row.total)}</Derived></b>{overs.has(row.fundId)
                            ? <Derived name={`${row.fundName} over capacity`} how={() => overHow(row)}><span className="da-overtag">Over by {plain(overs.get(row.fundId)!.by)}</span></Derived>
                            : <small>{facility ? `${(row.total / facility * 100).toFixed(1)}% of facility` : ''}</small>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>Allocated</td>
                      <td />
                      {tranches.map((tranche) => <td key={tranche.id} className="num"><Derived name="Allocated" how={() => footHow('allocated', tranche)}>{plain(tranche.allocated)}</Derived></td>)}
                      <td className="num"><Derived name="Allocated" how={() => footHow('allocated', null)}>{plain(preview.allocated)}</Derived></td>
                    </tr>
                    <tr>
                      <td>Target hold</td>
                      <td />
                      {tranches.map((tranche) => <td key={tranche.id} className="num"><Derived name="Target hold" how={() => footHow('target', tranche)}>{plain(tranche.targetAmount)}</Derived></td>)}
                      <td className="num"><Derived name="Target hold" how={() => footHow('target', null)}>{plain(preview.targetHold)}</Derived></td>
                    </tr>
                    <tr>
                      <td>Unallocated</td>
                      <td />
                      {tranches.map((tranche) => <td key={tranche.id} className="num"><Derived name="Unallocated" how={() => footHow('unallocated', tranche)}>{plain(tranche.targetAmount - tranche.allocated)}</Derived></td>)}
                      <td className="num"><Derived name="Unallocated" how={() => footHow('unallocated', null)}>{plain(preview.unallocated)}</Derived></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <aside className={`da-panel${running ? ' running' : ''}`} aria-busy={running}>
                {selectedRow ? (
                  <FundPanel
                    row={selectedRow}
                    parentName={preview.rows.find((item) => item.fundId === selectedRow.parentFundId)?.fundName}
                    tranches={tranches}
                    rows={preview.rows}
                    allocated={preview.allocated}
                    facility={facility}
                    edit={edit}
                    onEdit={(trancheId, cell) => (locked ? setError(LOCKED) : setEdit({
                      fundId: selectedRow.fundId,
                      trancheId,
                      amount: ((cell?.amount || 0) / 1_000_000).toFixed(2),
                      reason: cell?.reasonCode || '',
                      note: '',
                      type: trancheId === '*' ? 'exclude' : 'override',
                    }))}
                    onChange={setEdit}
                    onCancel={() => setEdit(null)}
                    readings={preview.capacities || []}
                    running={running}
                    over={overs.get(selectedRow.fundId) ? { by: overs.get(selectedRow.fundId)!.by, how: () => overHow(selectedRow) } : null}
                    compliance={scoreView}
                    funds={preview.rows}
                    onOpenHypo={() => { setTab('compliance'); if (!hypo.running) hypo.start(); }}
                    onApply={() => {
                      if (!edit) return;
                      const sleeve = selectedRow.level === 'SLEEVE';
                      if (!sleeve && !edit.reason) { setError('Choose a reason code.'); return; }
                      if (edit.reason === 'OTH' && edit.note.trim().length < 3) { setError('Add a note when the reason is Other.'); return; }
                      const amount = Number(edit.amount) * 1_000_000;
                      if (edit.type === 'override' && !Number.isFinite(amount)) { setError('Enter an amount.'); return; }
                      setError(null);
                      // An explicit override or exclusion releases the saved amounts, so everyone else is reallocated.
                      setAdjustments((current) => [
                        ...current.filter((item) => !item.saved && !(item.fundId === edit.fundId && item.trancheId === edit.trancheId)),
                        { fundId: edit.fundId, trancheId: edit.trancheId, type: edit.type, amount: edit.type === 'override' ? amount : null, reason: edit.reason || null, note: edit.note },
                      ]);
                      setEdit(null);
                    }}
                  />
                ) : <p className="da-note">Select a portfolio to see its allocation, liquidity, and limits.</p>}
              </aside>
            </div>
          </section>
        </>
      )}
    </div>
    </>
    </SurfaceDatesProvider>
  );
}

function AmountEdit({ amount, label, disabled, onCommit }: { amount: number; label: string; disabled?: boolean; onCommit: (next: number) => void }) {
  const shown = (amount / 1_000_000).toFixed(2);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  return (
    <input
      type="number"
      min={0}
      step={0.01}
      aria-label={label}
      disabled={disabled}
      title={disabled ? 'The allocation engine is running' : undefined}
      value={draft}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = Number(draft);
        if (!Number.isFinite(next) || next < 0) {
          setDraft(shown);
          return;
        }
        const dollars = Math.round(next * 1_000_000 * 100) / 100;
        if (Math.abs(dollars - amount) > 0.5) onCommit(dollars);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(shown);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/**
 * A typed amount is an override on that one cell. Saved amounts are not overrides, so
 * they stop pinning the grid and the engine reallocates every cell not overridden.
 */
function adjustmentsForAmount(current: Adjustment[], row: Row, trancheId: string, amount: number): Adjustment[] {
  const existing = current.find((item) => !item.saved && item.fundId === row.fundId && item.trancheId === trancheId);
  return [
    ...current.filter((item) => !item.saved && !(item.fundId === row.fundId && item.trancheId === trancheId)),
    { fundId: row.fundId, trancheId, type: 'override', amount, reason: existing?.reason ?? null, note: existing?.note ?? null },
  ];
}

function ineligibleLabel(kind?: string | null): string {
  if (kind === 'mandate') return 'Mandate';
  if (kind === 'guideline') return 'Guideline';
  if (kind === 'manual') return 'Excluded';
  if (kind === 'sub') return 'No eligible sub';
  if (kind === 'limit') return 'No room';
  return 'Not eligible';
}

function proRata(row: Row, trancheId: string, rows: Row[], tranches: Tranche[]): number {
  if (row.level === 'PORTFOLIO') {
    const peers = rows.filter((item) => item.level === 'PORTFOLIO');
    const available = peers.reduce((total, item) => total + item.availableCapital, 0);
    const target = tranches.find((tranche) => tranche.id === trancheId)?.targetAmount || 0;
    return available ? target * row.availableCapital / available : 0;
  }
  const siblings = rows.filter((item) => item.parentFundId === row.parentFundId);
  const available = siblings.reduce((total, item) => total + item.availableCapital, 0);
  const parentAmount = rows.find((item) => item.fundId === row.parentFundId)?.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0;
  return available ? parentAmount * row.availableCapital / available : 0;
}

function splitNote(cell: Cell, delta: number, sleeve: boolean): string {
  if (!cell.eligible) return cell.exclusionText || 'Not eligible';
  if (cell.overridden) return sleeve ? 'Manager split' : `Manual override${cell.reasonCode ? `, ${cell.reasonCode}` : ''}`;
  if (cell.capReason) return `Capped by ${cell.capReason}`;
  if (delta > 50_000) return sleeve ? 'Takes on share released by excluded or capped sub-portfolios' : 'Takes on share released by excluded or capped portfolios';
  if (delta < -50_000) return 'Share moved to other eligible entities';
  return 'In proportion to available capital';
}

function limitStatus(value: number, limit: number): { kind: string; label: string; ratio: number } {
  if (!(limit > 0)) return { kind: 'na', label: 'No limit', ratio: 0 };
  const ratio = value / limit;
  if (ratio > 1.0005) return { kind: 'breach', label: 'Over limit', ratio };
  if (ratio >= 0.995) return { kind: 'bind', label: 'At limit', ratio };
  if (ratio >= 0.85) return { kind: 'near', label: 'Near limit', ratio };
  return { kind: 'ok', label: 'Within limit', ratio };
}

function FundPanel({
  row,
  parentName,
  tranches,
  rows,
  allocated,
  facility,
  edit,
  onEdit,
  onChange,
  onCancel,
  onApply,
  readings,
  running,
  over,
  onOpenHypo,
  compliance,
  funds,
}: {
  row: Row;
  parentName?: string;
  tranches: Tranche[];
  rows: Row[];
  allocated: number;
  facility: number;
  edit: { fundId: string; trancheId: string; amount: string; reason: string; note: string; type: 'override' | 'exclude' } | null;
  onEdit: (trancheId: string, cell: Cell | undefined) => void;
  onChange: (next: { fundId: string; trancheId: string; amount: string; reason: string; note: string; type: 'override' | 'exclude' }) => void;
  onCancel: () => void;
  onApply: () => void;
  readings: CapacityReading[];
  /** The allocation engine is running: edits wait for it. */
  running: boolean;
  /** How far past capacity the fund is, when it is. */
  over: { by: number; how: () => Derivation } | null;
  onOpenHypo: () => void;
  compliance: Parameters<typeof ComplianceGaugeList>[0]['score'];
  funds: Array<{ fundId: string; fundName: string; parentFundId?: string | null }>;
}) {
  const sleeve = row.level === 'SLEEVE';
  const share = allocated ? row.total / allocated : 0;
  // The rules the capacity list already shows with their figure now and with the deal.
  const sized = sizedKeys(row.fundId, readings, rows);
  const used = row.availableCapital ? row.total / row.availableCapital : 0;
  const liquidity = limitStatus(row.total, row.availableCapital);

  return (
    <>
      <div className="da-ph">
        <div className="da-phrow">
          <div>
            <small>{sleeve ? `Sub-portfolio of ${parentName || 'portfolio'}` : 'Portfolio'}</small>
            <h3><Link href={`${domainHref('FUND')}/${row.fundId}`}>{row.fundName}</Link></h3>
          </div>
          {edit?.trancheId === '*' ? null : (
            <button type="button" className="btn" disabled={running} onClick={() => onEdit('*', undefined)}>Exclude entirely</button>
          )}
        </div>
        {edit?.trancheId === '*' && (
          <div className="da-editor">
            <h4>Exclude {row.fundName} entirely</h4>
            <p className="da-note">Every tranche amount moves to the {sleeve ? 'other sub-portfolios' : 'other eligible portfolios'} in proportion to available capital.</p>
            <label>Reason code ({sleeve ? 'optional, manager discretion' : 'required'})
              <select value={edit.reason} onChange={(event) => onChange({ ...edit, reason: event.target.value })}>
                <option value="">{sleeve ? 'No reason code (discretionary)' : 'Select a reason code'}</option>
                {REASONS.map(([code, label]) => <option key={code} value={code}>{code}: {label}</option>)}
              </select>
            </label>
            <label>Note ({edit.reason === 'OTH' ? 'required' : 'optional'})<textarea value={edit.note} onChange={(event) => onChange({ ...edit, note: event.target.value })} /></label>
            <div className="page-actions">
              <button type="button" className="btn btn-primary" disabled={running} onClick={onApply}>Apply adjustment</button>
              <button type="button" className="btn" onClick={onCancel}>Cancel</button>
            </div>
          </div>
        )}
        <div className="da-big"><Derived name={`${row.fundName} total`} how={() => ({
          title: `${row.fundName}, total allocation`,
          value: millions(row.total),
          formula: `${row.fundName}'s amount in each tranche, added up. It is ${(share * 100).toFixed(1)}% of the ${plain(allocated)} allocated${facility ? ` and ${(row.total / facility * 100).toFixed(1)}% of the ${plain(facility)} facility` : ''}.`,
          rows: tranches.map((tranche) => ({ label: tranche.label || tranche.name, value: plain(row.cells.find((item) => item.trancheId === tranche.id)?.amount || 0) })),
        })}>{millions(row.total)}</Derived></div>
        {over && <Derived name={`${row.fundName} over capacity`} how={over.how}><span className="da-overtag">Over capacity by {plain(over.by)}</span></Derived>}
        <p className="da-note">{(share * 100).toFixed(1)}% of the allocated hold, {facility ? `${(row.total / facility * 100).toFixed(1)}% of the facility` : ''}</p>
      </div>
      <section>
        <h4>Tranche allocations</h4>
        <table className="da-mini">
          <thead><tr><th>Tranche</th><th className="num">Amount</th><th className="num">vs pro-rata</th></tr></thead>
          <tbody>
            {tranches.map((tranche) => {
              const cell = row.cells.find((item) => item.trancheId === tranche.id);
              const base = proRata(row, tranche.id, rows, tranches);
              const delta = cell?.eligible ? (cell.amount - base) : 0;
              const open = edit?.fundId === row.fundId && edit.trancheId === tranche.id;
              return (
                <Fragment key={tranche.id}>
                  <tr className={cell?.eligible && !running ? 'link' : ''} onClick={() => cell?.eligible && !running && onEdit(tranche.id, cell)}>
                    <td>
                      <div className="da-tranchename">
                        {cell?.eligible ? <span className="da-twist" aria-hidden="true">{open ? '▾' : '▸'}</span> : <span className="da-twist" />}
                        <span>
                          <b>{tranche.label || tranche.name}</b>
                          <small>{cell ? splitNote(cell, delta, sleeve) : ''}</small>
                        </span>
                      </div>
                    </td>
                    <td className="num"><Derived name={`${tranche.name} amount`} how={() => ({
                      title: `${row.fundName}, ${tranche.label || tranche.name}`,
                      value: plain(cell?.amount || 0),
                      formula: cell ? splitNote(cell, delta, sleeve) : 'Not in this tranche.',
                      rows: [
                        { label: 'Engine amount', value: plain(cell?.systemAmount || 0) },
                        { label: 'Available capital', value: plain(row.availableCapital), bind: attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName) },
                      ],
                    })}>{plain(cell?.amount || 0)}</Derived></td>
                    <td className={`num ${delta > 50_000 ? 'up' : delta < -50_000 ? 'dn' : ''}`}>{cell?.eligible ? (
                      <Derived name={`${tranche.name} against pro-rata`} how={() => ({
                        title: `${row.fundName}, ${tranche.label || tranche.name} against pro-rata`,
                        value: Math.abs(delta) < 50_000 ? '0.00' : plain(delta),
                        formula: sleeve
                          ? 'The amount less this sub-portfolio\'s pro-rata share of its portfolio\'s amount in the tranche: its available capital over its sibling sub-portfolios\' available capital. Differences under 0.05 show as 0.00.'
                          : 'The amount less this portfolio\'s pro-rata share of our hold of the tranche: its available capital over every portfolio\'s available capital. Differences under 0.05 show as 0.00.',
                        rows: [
                          { label: 'Amount', value: plain(cell?.amount || 0) },
                          { label: 'Pro-rata share', value: plain(base) },
                          { label: 'Available capital', value: plain(row.availableCapital), bind: attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName) },
                        ],
                      })}>{Math.abs(delta) < 50_000 ? '0.00' : `${delta > 0 ? '+' : ''}${plain(delta)}`}</Derived>
                    ) : 'n/a'}</td>
                  </tr>
                  {open && edit && (
                    <tr key={`${tranche.id}-edit`}><td colSpan={3}>
                      <div className="da-editor">
                        <h4>{edit.type === 'exclude' ? `Exclude from ${tranche.name}` : `Override ${tranche.name}`}</h4>
                        <div className="da-seg2">
                          <button type="button" aria-pressed={edit.type === 'override'} onClick={() => onChange({ ...edit, type: 'override' })}>Override amount</button>
                          <button type="button" aria-pressed={edit.type === 'exclude'} onClick={() => onChange({ ...edit, type: 'exclude' })}>Exclude from tranche</button>
                        </div>
                        {edit.type === 'override' ? (
                          <>
                            <label>Amount ($M)<input value={edit.amount} onChange={(event) => onChange({ ...edit, amount: event.target.value })} /></label>
                            <p className="da-note">{sleeve
                              ? `System split ${plain(cell?.systemAmount || 0)}. The rest of the portfolio’s amount in this tranche is re-spread across its other sub-portfolios. The portfolio total does not change.`
                              : `System allocation ${plain(cell?.systemAmount || 0)}. The difference is re-spread across the other eligible portfolios.`}</p>
                          </>
                        ) : (
                          <p className="da-note">Its {plain(cell?.amount || 0)} in this tranche moves to the {sleeve ? 'other sub-portfolios' : 'other eligible portfolios'} in proportion to available capital.</p>
                        )}
                        <label>Reason code ({sleeve ? 'optional, manager discretion' : 'required'})
                          <select value={edit.reason} onChange={(event) => onChange({ ...edit, reason: event.target.value })}>
                            <option value="">{sleeve ? 'No reason code (discretionary)' : 'Select a reason code'}</option>
                            {REASONS.map(([code, label]) => <option key={code} value={code}>{code}: {label}</option>)}
                          </select>
                        </label>
                        <label>Note ({edit.reason === 'OTH' ? 'required' : 'optional'})<textarea value={edit.note} onChange={(event) => onChange({ ...edit, note: event.target.value })} placeholder="Context for the audit trail" /></label>
                        <div className="page-actions">
                          <button type="button" className="btn btn-primary" disabled={running} onClick={onApply}>Apply adjustment</button>
                          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
                        </div>
                      </div>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </section>
      <section>
        <h4>Liquidity</h4>
        <table>
          <tbody>
            <tr><td>Cash on hand</td><td><InspectValue bind={attrBind(row.fundId, 'FUND', 'FUND_CASH_BALANCE', 'Cash Balance', row.fundName)} value={row.cash}>{plain(row.cash || 0)}</InspectValue></td></tr>
            <tr><td>Undrawn commitments</td><td><InspectValue bind={attrBind(row.fundId, 'FUND', 'FUND_UNDRAWN_COMMITMENTS', 'Undrawn Commitments', row.fundName)} value={row.undrawn}>{plain(row.undrawn || 0)}</InspectValue></td></tr>
            <tr><td>Credit line headroom</td><td><InspectValue bind={attrBind(row.fundId, 'FUND', 'FUND_CREDIT_LINE_HEADROOM', 'Credit Line Headroom', row.fundName)} value={row.line}>{plain(row.line || 0)}</InspectValue></td></tr>
            <tr><td>Reserved for pipeline</td><td><InspectValue bind={attrBind(row.fundId, 'FUND', 'FUND_PIPELINE_RESERVE', 'Pipeline Reserve', row.fundName)} value={row.reserve}>{plain(row.reserve || 0)}</InspectValue></td></tr>
            <tr><td><b>Available capital</b></td><td><b><InspectValue bind={attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName)} value={row.availableCapital}>{plain(row.availableCapital)}</InspectValue></b></td></tr>
            <tr><td>Used by this deal</td><td><Derived name="Used by this deal" how={() => ({
              title: `${row.fundName}, used by this deal`,
              value: `${plain(row.total)} (${Math.round(used * 100)}%)`,
              formula: 'The fund\'s total allocation on this deal, and its share of the fund\'s available capital.',
              rows: [
                { label: 'Total allocation', value: plain(row.total) },
                { label: 'Available capital', value: plain(row.availableCapital), bind: attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName) },
              ],
            })}>{plain(row.total)} ({Math.round(used * 100)}%)</Derived></td></tr>
            <tr><td>Remaining after deal</td><td><Derived name="Remaining after deal" how={() => ({
              title: `${row.fundName}, remaining after this deal`,
              value: plain(Math.max(0, row.availableCapital - row.total)),
              formula: 'Available capital less the total allocation on this deal, never below zero.',
              rows: [
                { label: 'Available capital', value: plain(row.availableCapital), bind: attrBind(row.fundId, 'FUND', 'FUND_AVAILABLE_CAPITAL', 'Available Capital', row.fundName) },
                { label: 'Total allocation', value: plain(row.total) },
              ],
            })}>{plain(Math.max(0, row.availableCapital - row.total))}</Derived></td></tr>
          </tbody>
        </table>
        <div className={`da-gauge ${liquidity.kind}`}><i style={{ width: `${Math.min(100, liquidity.ratio * 100)}%` }} /></div>
      </section>
      <section>
        <h4>Compliance with this allocation</h4>
        <CapacityRules fundId={row.fundId} readings={readings} rows={rows} tranches={tranches} onOpenHypo={onOpenHypo}>
          <ComplianceGaugeList fundId={row.fundId} funds={funds} score={compliance} part="moved" sized={sized} />
        </CapacityRules>
      </section>
      <section>
        <h4>Already outside the limit, not changed by this deal</h4>
        <ComplianceGaugeList fundId={row.fundId} funds={funds} score={compliance} part="outside" />
      </section>
    </>
  );
}

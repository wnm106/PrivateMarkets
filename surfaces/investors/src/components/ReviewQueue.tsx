'use client';

import { useMemo } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { day, pct } from '../lib/format';
import { caseBind, hitBind, investorKycBind, kycBind, queueHow, requirementBind } from '../lib/kyc-how';
import type { KycQueue, KycQueueItem } from '../lib/kyc-types';
import type { BindTarget, Derivation } from './common';
import { Bound, Derived } from './common';
import { queueLine } from '../lib/kyc-rows';

const KIND_GROUP: Record<KycQueueItem['kind'], string> = { HIT: 'ALERTS', AML: 'ALERTS', CASE: 'CASES', REFRESH: 'REFRESH', EVIDENCE: 'EVIDENCE' };
const GROUP_LABEL: Record<string, string> = { ALERTS: 'Matches and alerts', CASES: 'Open cases', REFRESH: 'Reviews coming due', EVIDENCE: 'Evidence expiring' };
const KIND_WORD: Record<KycQueueItem['kind'], string> = { HIT: 'Screening match', AML: 'Monitoring alert', CASE: 'Case', REFRESH: 'Review due', EVIDENCE: 'Evidence expiring' };
const GROUP_WHY: Record<string, string> = {
  ALERTS: 'Screening matches and monitoring alerts on the investors or their parties that are open or escalated.',
  CASES: 'KYC cases that are open, waiting on the investor, in review or awaiting approval.',
  REFRESH: 'Investors whose next review date is past or within the policy notice, with no case open for it yet.',
  EVIDENCE: 'Verified evidence that expires within 30 days of the As Of date.',
};

function countHow(title: string, value: number, formula: string, rows: KycQueueItem[]): Derivation {
  return {
    title, value: String(value), formula: `${formula} Read at the As Of and Known dates.`,
    rows: rows.slice(0, 40).map((item) => ({ label: item.investor, sub: [item.about, item.detail].filter(Boolean).join(' · ') || undefined, value: KIND_WORD[item.kind], bind: detailBind(item) || undefined })),
    more: Math.max(0, rows.length - 40),
  };
}

const RISK_TONE: Record<string, string> = { PROHIBITED: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'ok' };

const text = (value: unknown) => (value == null || value === '' ? null : String(value));
const itemName = (item: KycQueueItem) => `${item.detail || KIND_WORD[item.kind]} · ${item.about || item.investor}`;

/** What the item's type points back to: the list type of a match, the type of a case or requirement. */
function detailBind(item: KycQueueItem): BindTarget | null {
  const named = { id: item.itemId, name: itemName(item) };
  switch (item.kind) {
    case 'HIT': return hitBind(named, 'SCRHIT_LIST_TYPE', 'List Type');
    case 'CASE': return caseBind(named, 'KYCCASE_TYPE', 'Case Type');
    case 'EVIDENCE': return requirementBind(named, 'KYCREQ_TYPE', 'Requirement');
    case 'AML': return kycBind(item.itemId, itemName(item), 'AML_ALERT', 'AMLALERT_TYPE', 'Alert Type');
    default: return null;
  }
}

function dueBind(item: KycQueueItem): BindTarget | null {
  const named = { id: item.itemId, name: itemName(item) };
  switch (item.kind) {
    case 'CASE': return caseBind(named, 'KYCCASE_DUE_ON', 'Due On');
    case 'EVIDENCE': return requirementBind(named, 'KYCREQ_EXPIRES_ON', 'Evidence Expires On');
    case 'REFRESH': return investorKycBind({ investorId: item.investorId, investorName: item.investor }, 'INVESTOR_KYC_NEXT_REVIEW', 'Next KYC Review');
    default: return null;
  }
}

function raisedBind(item: KycQueueItem): BindTarget | null {
  switch (item.kind) {
    case 'HIT': return text(item.extra.resultId) ? kycBind(String(item.extra.resultId), `${item.about || item.investor} screening`, 'SCREENING_RESULT', 'SCREEN_RUN_AT', 'Screened At') : null;
    case 'CASE': return caseBind({ id: item.itemId, name: itemName(item) }, 'KYCCASE_OPENED_ON', 'Opened On');
    case 'AML': return kycBind(item.itemId, itemName(item), 'AML_ALERT', 'AMLALERT_RAISED_ON', 'Raised On');
    default: return null;
  }
}

/** Where an item is worked: a match opens on the investor's Alerts tab, the rest on its KYC tab. */
export function queueHref(basePath: string, item: KycQueueItem): string {
  const base = `${basePath}?investor=${item.investorId}`;
  if (item.kind === 'HIT') return `${base}&tab=alerts&hit=${item.itemId}`;
  if (item.kind === 'AML') return `${base}&tab=alerts`;
  if (item.kind === 'CASE') return `${base}&tab=kyc&case=${item.itemId}`;
  return `${base}&tab=kyc`;
}

/** The Review queue: everything across the investors that waits on a compliance decision. */
export function ReviewQueue({ queue, noticeDays }: { queue: KycQueue; noticeDays: number | null }) {
  const host = useSurfaceHost();
  const [sort, setSort] = host.useQueryParam('qsort');
  const columns = useMemo<SurfaceGridColumn<KycQueueItem>[]>(() => [
    {
      id: 'what', header: 'What', value: (item) => item.detail || KIND_WORD[item.kind], flex: 2, minWidth: 190,
      searchText: (item) => queueLine(item),
      cell: (item) => {
        const bind = detailBind(item);
        const shown = <><b>{item.detail || KIND_WORD[item.kind]}</b><small className="x-qline">{queueLine(item)}</small></>;
        return bind ? <Bound {...bind} value={item.detail || ''}>{shown}</Bound> : <Derived name="Review due" how={() => queueHow(item, noticeDays)}>{shown}</Derived>;
      },
    },
    { id: 'investor', header: 'Investor', value: (item) => item.investor, flex: 2, minWidth: 170, cell: (item) => <SurfaceLink href={`${host.basePath}?investor=${item.investorId}`}>{item.investor}</SurfaceLink> },
    { id: 'about', header: 'About', value: (item) => item.about || 'The investor', flex: 1, minWidth: 140, cell: (item) => item.about || <span className="x-nil">The investor</span> },
    {
      id: 'rating', header: 'Risk', value: (item) => item.ratingLabel, minWidth: 100,
      cell: (item) => <Bound {...investorKycBind({ investorId: item.investorId, investorName: item.investor }, 'INVESTOR_RISK_RATING', 'AML Risk Rating')} value={item.ratingLabel || ''}><span className={`x-kycst ${RISK_TONE[item.rating || ''] || ''}`}>{item.ratingLabel || 'Not rated'}</span></Bound>,
    },
    {
      id: 'raised', header: 'Raised', value: (item) => item.raisedOn, minWidth: 110,
      cell: (item) => {
        const bind = raisedBind(item);
        if (!item.raisedOn) return <span className="x-nil">—</span>;
        return bind ? <Bound {...bind} value={item.raisedOn}>{day(item.raisedOn)}</Bound> : day(item.raisedOn);
      },
    },
    {
      id: 'due', header: 'Due', value: (item) => item.dueOn, minWidth: 110,
      cell: (item) => {
        const bind = dueBind(item);
        if (!item.dueOn) return <span className="x-nil">—</span>;
        const past = item.dueOn < queue.asOf;
        const shown = <span className={past ? 'x-kyc-past' : ''}>{day(item.dueOn)}</span>;
        return bind ? <Bound {...bind} value={item.dueOn}>{shown}</Bound> : shown;
      },
    },
    {
      id: 'why', header: 'Why it is here', value: (item) => KIND_WORD[item.kind], minWidth: 150,
      cell: (item) => <Derived name="Why it is on the queue" how={() => queueHow(item, noticeDays)}>{KIND_WORD[item.kind]}</Derived>,
    },
    { id: 'open', header: '', value: () => null, minWidth: 90, cell: (item) => <SurfaceLink className="btn btn-sm" href={queueHref(host.basePath, item)}>{item.kind === 'HIT' ? 'Review' : 'Open'}</SurfaceLink> },
  ], [host.basePath, noticeDays, queue.asOf]);

  return (
    <>
      <div className="da-facts x-qfacts" role="group" aria-label="What waits on a decision">
        <div className="da-fact">
          <span>On hold</span>
          <strong><Derived name="Investors on hold" how={() => countHow('Investors on hold', queue.onHold, 'Investors whose KYC standing is On hold at the As Of date: an open sanctions match or monitoring alert stands on the investor or one of its parties. Calls and distributions stop until it is decided.', queue.items.filter((item) => item.kind === 'HIT' && item.detailCode === 'SANCTIONS'))} className={queue.onHold ? 'x-kyc-past' : ''}>{queue.onHold}</Derived></strong>
          <small>of {queue.investors} investors</small>
        </div>
        {(['ALERTS', 'CASES', 'REFRESH', 'EVIDENCE'] as const).map((group) => {
          const rows = queue.items.filter((item) => KIND_GROUP[item.kind] === group);
          return (
            <div className="da-fact" key={group}>
              <span>{GROUP_LABEL[group]}</span>
              <strong><Derived name={GROUP_LABEL[group]} how={() => countHow(GROUP_LABEL[group], rows.length, GROUP_WHY[group], rows)}>{rows.length}</Derived></strong>
            </div>
          );
        })}
      </div>
      <host.Grid<KycQueueItem>
        rows={queue.items}
        columns={columns}
        rowId={(item) => `${item.kind}:${item.itemId}:${item.investorId}`}
        groupBy={{ key: (item) => KIND_GROUP[item.kind], label: (key, rows) => `${GROUP_LABEL[key]} (${rows.length})`, order: ['ALERTS', 'CASES', 'REFRESH', 'EVIDENCE'] }}
        search={{ placeholder: 'Search the queue', noun: ['item', 'items'] }}
        sort={[sort, setSort]}
        rowHeight={48}
        emptyMessage="Nothing waits on a KYC decision at this As Of date."
      />
    </>
  );
}

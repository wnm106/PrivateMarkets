/** Rows the Alerts tab and the Review queue draw, shared with what they publish to the assistant. */
import { pct } from './format';
import type { InvestorKyc, KycHit, KycQueueItem, KycScreening } from './kyc-types';

export const OPEN_HIT = new Set(['OPEN', 'ESCALATED']);

export interface HitRow { hit: KycHit; screening: KycScreening }

/** Every hit on the investor and its parties, open ones first, newest screening first. */
export function hitRows(kyc: InvestorKyc): HitRow[] {
  const rows = kyc.screenings.flatMap((screening) => screening.hits.map((hit) => ({ hit, screening })));
  return rows.sort((a, b) => Number(OPEN_HIT.has(b.hit.disposition.code || '')) - Number(OPEN_HIT.has(a.hit.disposition.code || ''))
    || (b.screening.runAt || '').localeCompare(a.screening.runAt || ''));
}


const text = (value: unknown) => (value == null || value === '' ? null : String(value));

/** One line on what the item is: the match's list and score, the case's progress, the alert's amount. */
export function queueLine(item: KycQueueItem): string {
  const e = item.extra;
  if (item.kind === 'HIT') return [text(e.matchedName), text(e.list), e.score != null ? `${pct(Number(e.score), 0)} match` : null, Number(e.approvals) > 1 ? `${e.approvals} approvers` : null].filter(Boolean).join(' · ');
  if (item.kind === 'CASE') return [text(e.status)?.replace(/_/g, ' ').toLowerCase(), e.requirements != null ? `${e.met ?? 0} of ${e.requirements} requirements met` : null].filter(Boolean).join(' · ');
  if (item.kind === 'AML') return [text(e.seen), e.amount != null ? `$${Number(e.amount).toLocaleString('en-US')}` : null].filter(Boolean).join(' · ');
  if (item.kind === 'REFRESH') return item.detailCode === 'REFRESH_DUE' ? 'Past its review date' : 'Review date within the notice period';
  return '';
}


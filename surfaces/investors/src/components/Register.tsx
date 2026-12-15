'use client';

import { useMemo } from 'react';
import { SurfaceLink, useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { day } from '../lib/format';
import {
  investorKycBind, registerCountHow, registerOpenHow, registerOwnersHow, registerOwnershipHow, registerRatingHow,
  registerScreenedHow, registerStandingHow,
} from '../lib/kyc-how';
import type { KycCount, KycRegister, KycRegisterRow } from '../lib/kyc-types';
import { Bound, Derived } from './common';

const STANDING_TONE: Record<string, string> = { ON_HOLD: 'bad', REJECTED: 'bad', REFRESH_DUE: 'warn', IN_REVIEW: 'warn', NOT_STARTED: '', CLEARED: 'ok' };
const RISK_TONE: Record<string, string> = { PROHIBITED: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'ok' };
const STANDING_WHY: Record<string, string> = {
  ON_HOLD: 'Investors On hold: an open, escalated or confirmed sanctions match stands on the investor or one of its parties.',
  REJECTED: 'Investors whose last KYC case was rejected.',
  NOT_STARTED: 'Investors with no KYC case decided yet.',
  REFRESH_DUE: 'Cleared investors whose next review date has passed.',
  IN_REVIEW: 'Investors with a KYC case open.',
  CLEARED: 'Investors whose last KYC case was approved and whose next review has not passed.',
};

const investorOf = (row: KycRegisterRow) => ({ investorId: row.investorId, investorName: row.investor });

/**
 * The KYC register: every investor's KYC standing, for an audit or a regulator. The counts above
 * filter the grid by standing or rating (kept in the URL); each column filters under its header.
 */
export function KycRegisterView({ register }: { register: KycRegister }) {
  const host = useSurfaceHost();
  const [sort, setSort] = host.useQueryParam('rsort');
  const [standing, setStanding] = host.useQueryParam('standing');
  const [rating, setRating] = host.useQueryParam('rating');
  const rows = useMemo(() => register.rows.filter((row) =>
    (!standing || row.standing.code === standing) && (!rating || (row.rating.code || 'NONE') === rating)), [register.rows, standing, rating]);

  const columns = useMemo<SurfaceGridColumn<KycRegisterRow>[]>(() => [
    { id: 'investor', header: 'Investor', value: (row) => row.investor, flex: 2, minWidth: 190, cell: (row) => <SurfaceLink href={`${host.basePath}?investor=${row.investorId}&tab=kyc`}>{row.investor}</SurfaceLink> },
    {
      id: 'standing', header: 'Standing', value: (row) => row.standing.label, minWidth: 130,
      cell: (row) => <Derived name="KYC standing" how={() => registerStandingHow(row)}><span className={`x-kycst ${STANDING_TONE[row.standing.code || ''] || ''}`}>{row.standing.label}</span></Derived>,
    },
    {
      id: 'rating', header: 'Risk', value: (row) => row.rating.label, minWidth: 110,
      cell: (row) => {
        const shown = <span className={`x-kycst ${RISK_TONE[row.rating.code || ''] || ''}`}>{row.rating.label || 'Not rated'}{row.ratingApproved ? '' : ' (proposed)'}</span>;
        return row.ratingApproved
          ? <Bound {...investorKycBind(investorOf(row), 'INVESTOR_RISK_RATING', 'AML Risk Rating')} value={row.rating.label || ''}>{shown}</Bound>
          : <Derived name="Proposed risk rating" how={() => registerRatingHow(row)}>{shown}</Derived>;
      },
    },
    {
      id: 'approved', header: 'Approved', value: (row) => row.approvedOn, minWidth: 110,
      cell: (row) => <Bound {...investorKycBind(investorOf(row), 'INVESTOR_KYC_APPROVED_ON', 'KYC Approved On')} value={row.approvedOn || ''}>{row.approvedOn ? day(row.approvedOn) : <span className="x-nil">—</span>}</Bound>,
    },
    {
      id: 'next', header: 'Next review', value: (row) => row.nextReview, minWidth: 115,
      cell: (row) => <Bound {...investorKycBind(investorOf(row), 'INVESTOR_KYC_NEXT_REVIEW', 'Next KYC Review')} value={row.nextReview || ''}>{row.nextReview ? <span className={row.reviewState === 'PAST' ? 'x-kyc-past' : ''}>{day(row.nextReview)}</span> : <span className="x-nil">—</span>}</Bound>,
    },
    {
      id: 'owners', header: "Owners id'd", value: (row) => row.identifiedPct, kind: 'number', minWidth: 110,
      cell: (row) => <Derived name="Ownership identified" how={() => registerOwnershipHow(row)}>{row.identifiedPct == null ? <span className="x-nil">None recorded</span> : <span className={row.ownershipGaps ? 'x-kyc-past' : ''}>{row.identifiedPct}%{row.ownershipGaps ? ' gap' : ''}</span>}</Derived>,
    },
    {
      id: 'ubos', header: 'UBOs verified', value: (row) => row.beneficialOwnersVerified, kind: 'number', minWidth: 115,
      cell: (row) => <Derived name="Beneficial owners verified" how={() => registerOwnersHow(row)}><span className={row.beneficialOwnersVerified < row.beneficialOwners ? 'x-kyc-past' : ''}>{row.beneficialOwnersVerified} of {row.beneficialOwners}</span></Derived>,
    },
    {
      id: 'screened', header: 'Screened', value: (row) => row.lastScreened, minWidth: 115,
      cell: (row) => <Derived name="Last screened" how={() => registerScreenedHow(row)}>{row.lastScreened ? <span className={row.unscreened ? 'x-kyc-past' : ''}>{day(row.lastScreened.slice(0, 10))}</span> : <span className="x-kyc-past">Never</span>}</Derived>,
    },
    {
      id: 'open', header: 'Open items', value: (row) => row.openItems, kind: 'number', minWidth: 100,
      cell: (row) => <Derived name="Open KYC items" how={() => registerOpenHow(row)}>{row.openItems}</Derived>,
    },
    {
      id: 'fatca', header: 'FATCA', value: (row) => row.fatca.label, minWidth: 140,
      cell: (row) => <Bound {...investorKycBind(investorOf(row), 'INVESTOR_FATCA_CLASS', 'FATCA Classification')} value={row.fatca.label || ''}>{row.fatca.label || <span className="x-nil">—</span>}</Bound>,
    },
    {
      id: 'eligibility', header: 'Eligibility', value: (row) => row.eligibility.map((one) => one.label).join(', '), flex: 1, minWidth: 150,
      cell: (row) => <Bound {...investorKycBind(investorOf(row), 'INVESTOR_ELIGIBILITY', 'Investor Eligibility')} value={row.eligibility.map((one) => one.label).join(', ')}>{row.eligibility.length ? row.eligibility.map((one) => one.label).join(', ') : <span className="x-nil">—</span>}</Bound>,
    },
  ], [host.basePath]);

  const chip = (count: KycCount, on: boolean, set: (value: string | null) => void, kind: 'standing' | 'rating') => {
    const matching = register.rows.filter((row) => (kind === 'standing' ? row.standing.code : row.rating.code || 'NONE') === count.code);
    const why = kind === 'standing' ? STANDING_WHY[count.code] || `Investors whose standing is ${count.label}.` : `Investors rated ${count.label}: the approved rating, or the rating the score proposes when none is approved.`;
    return (
      <button key={`${kind}:${count.code}`} type="button" className={`pipe-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => set(on ? null : count.code)}>
        {count.label} <Derived name={`${count.label} investors`} how={() => registerCountHow(`${count.label} investors`, matching, `${why} Read at the As Of and Known dates.`)}>{count.count}</Derived>
      </button>
    );
  };

  return (
    <>
      <div className="pipe-tools x-rtools" role="group" aria-label="Filter the register">
        <div className="l">
          <span className="da-note">Standing</span>
          {register.standings.map((count) => chip(count, standing === count.code, setStanding, 'standing'))}
          <span className="da-note">Risk</span>
          {register.ratings.map((count) => chip(count, rating === count.code, setRating, 'rating'))}
        </div>
        <div className="r"><span className="da-note">Showing {rows.length} of {register.investors} investors · as of {day(register.asOf)}</span></div>
      </div>
      <host.Grid<KycRegisterRow>
        rows={rows}
        columns={columns}
        rowId={(row) => row.investorId}
        search={{ placeholder: 'Search the register', noun: ['investor', 'investors'] }}
        sort={[sort, setSort]}
        rowHeight={44}
        emptyMessage={standing || rating ? 'No investor matches these filters.' : 'No investors yet.'}
      />
    </>
  );
}

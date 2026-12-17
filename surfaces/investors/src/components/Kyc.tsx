'use client';

import { useMemo, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { day, pct } from '../lib/format';
import {
  beneficialHow, caseBind, coverageHow, effectiveHow, factorHow, hitBind, identifiedHow, investorKycBind, maskedHow, ownersHow, partyBind,
  requirementBind, roleBind, scoreHow, screeningBind, standingHow,
} from '../lib/kyc-how';
import type { InvestorKyc, KycCase, KycLabel, KycParty, KycRequirement, KycRiskFactor, KycScreening, KycTreeRow } from '../lib/kyc-types';
import { Bound, Derived, Empty } from './common';

const label = (value: KycLabel | null | undefined, empty = '—') => value?.label || empty;
const gridHeight = (rows: number, row = 40) => `${Math.min(460, 46 + Math.max(rows, 1) * row)}px`;

/** A bound value, or a quiet dash when the record holds none (still right-clickable, to see that nothing is on file). */
function B({ id, name, domain, code, attr, value }: { id: string; name: string; domain: string; code: string; attr: string; value: string | null | undefined }) {
  return <Bound entityId={id} entityName={name} domainCode={domain} code={code} name={attr} value={value || ''}>{value || <span className="x-nil">Not recorded</span>}</Bound>;
}

const TONE: Record<string, string> = { ON_HOLD: 'bad', REJECTED: 'bad', REFRESH_DUE: 'warn', NOT_STARTED: 'warn', IN_REVIEW: 'warn', CLEARED: 'ok' };
const RISK_TONE: Record<string, string> = { PROHIBITED: 'bad', HIGH: 'bad', MEDIUM: 'warn', LOW: 'ok' };
const REQ_TONE: Record<string, string> = { VERIFIED: 'ok', WAIVED: 'ok', RECEIVED: 'warn', OUTSTANDING: 'warn', EXPIRED: 'bad', REJECTED: 'bad' };
const HIT_TONE: Record<string, string> = { OPEN: 'bad', ESCALATED: 'bad', TRUE_MATCH: 'warn', FALSE_POSITIVE: 'ok' };

// ---------- ribbon ----------

/** The ribbon's KYC values: standing, risk and next review, read-only, each answering right-click. */
export function KycFacts({ kyc }: { kyc: InvestorKyc }) {
  const s = kyc.standing;
  const rating = kyc.profile.rating;
  return (
    <>
      <div>
        <dt>KYC</dt>
        <dd>
          {s ? <Derived name="KYC standing" how={() => standingHow(kyc)} className={`x-kycst ${TONE[s.standing.code || ''] || ''}`}>{label(s.standing)}</Derived> : '—'}
          {kyc.profile.approvedOn && <small>approved {day(kyc.profile.approvedOn)}</small>}
        </dd>
      </div>
      <div>
        <dt>Risk</dt>
        <dd>
          <Bound {...investorKycBind(kyc, 'INVESTOR_RISK_RATING', 'AML Risk Rating')} value={rating.label || ''}>
            <span className={`x-kycst ${RISK_TONE[rating.code || ''] || ''}`}>{rating.label || 'Not rated'}</span>
          </Bound>
          {kyc.risk && <small><Derived name="Risk score" how={() => scoreHow(kyc)}>score {kyc.risk.score}</Derived>{kyc.risk.rating !== rating.code ? ` (now ${kyc.risk.ratingLabel || kyc.risk.rating})` : ''}</small>}
        </dd>
      </div>
      <div>
        <dt>Next review</dt>
        <dd>
          <Bound {...investorKycBind(kyc, 'INVESTOR_KYC_NEXT_REVIEW', 'Next KYC Review')} value={kyc.profile.nextReview || ''}>
            <span className={s?.reviewState === 'PAST' ? 'x-kyc-past' : s?.reviewState === 'SOON' ? 'x-kyc-soon' : ''}>{day(kyc.profile.nextReview) || 'Not set'}</span>
          </Bound>
          {s?.reviewState === 'PAST' && <small>past due</small>}
          {s?.reviewState === 'SOON' && <small>within {kyc.policy?.reviewNoticeDays ?? 60} days</small>}
        </dd>
      </div>
    </>
  );
}

/** The red line under the ribbon while the investor is On hold, saying why and linking to the hit. */
export function HoldBanner({ kyc, onOpenParty }: { kyc: InvestorKyc; onOpenParty: (partyId: string) => void }) {
  const s = kyc.standing;
  if (!s || s.standing.code !== 'ON_HOLD') return null;
  const screening = kyc.screenings.find((one) => one.hits.some((hit) => hit.id === s.holdHitId));
  return (
    <p className="x-hold" role="alert">
      <Derived name="KYC standing" how={() => standingHow(kyc)}>{s.reason || 'On hold.'}</Derived>
      {screening && screening.subjectId !== kyc.investorId && <> <button type="button" className="btn btn-sm" onClick={() => onOpenParty(screening.subjectId)}>Open {screening.subjectName}</button></>}
    </p>
  );
}

// ---------- KYC tab ----------

function caseLine(record: KycCase): string {
  if (record.open) return `${label(record.status)} · due ${day(record.dueOn) || '—'}`;
  return `${label(record.status)} ${record.decidedOn ? day(record.decidedOn) : ''}`.trim();
}

export function KycTab({ kyc, caseId, onCase }: { kyc: InvestorKyc; caseId: string | null; onCase: (id: string | null) => void }) {
  const chosen = kyc.cases.find((record) => record.id === caseId) || kyc.cases[0] || null;
  return (
    <div className="x-kyc">
      <nav className="x-kyctree" aria-label="Cases">
        <h3>Cases</h3>
        {kyc.cases.length === 0 && <p className="x-nil">No case yet. A case opens when the investor is onboarded or reviewed.</p>}
        <ul role="tree">
          {kyc.cases.map((record) => (
            <li key={record.id} role="treeitem" aria-selected={record.id === chosen?.id}>
              <button type="button" className={record.id === chosen?.id ? 'on' : ''} onClick={() => onCase(record.id === kyc.cases[0]?.id ? null : record.id)}>
                <b>{label(record.type, 'Case')}{record.fundName ? ` · ${record.fundName}` : ''}</b>
                <span className={record.overdue ? 'x-kyc-past' : ''}>{caseLine(record)}{record.overdue ? ' · overdue' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="da-panel x-kycpanel">
        {chosen ? <CaseView kyc={kyc} record={chosen} /> : <section><h4>Where the investor stands</h4><Standing kyc={kyc} /></section>}
      </div>
    </div>
  );
}

function Standing({ kyc }: { kyc: InvestorKyc }) {
  const s = kyc.standing;
  return (
    <dl className="x-kycdl">
      <div><dt>Standing</dt><dd>{s ? <Derived name="KYC standing" how={() => standingHow(kyc)}>{label(s.standing)}</Derived> : '—'}</dd></div>
      <div><dt>Rating</dt><dd><Bound {...investorKycBind(kyc, 'INVESTOR_RISK_RATING', 'AML Risk Rating')} value={kyc.profile.rating.label || ''}>{kyc.profile.rating.label || 'Not rated'}</Bound></dd></div>
      <div><dt>Score now</dt><dd>{kyc.risk ? <Derived name="Risk score" how={() => scoreHow(kyc)}>{kyc.risk.score} → {kyc.risk.ratingLabel || kyc.risk.rating}</Derived> : '—'}</dd></div>
    </dl>
  );
}

function CaseView({ kyc, record }: { kyc: InvestorKyc; record: KycCase }) {
  const host = useSurfaceHost();
  const c = (code: string, attr: string, value: string | null | undefined) => <B id={record.id} name={record.name} domain="KYC_CASE" code={code} attr={attr} value={value} />;
  const scoreNow = kyc.risk;
  return (
    <>
      <section>
        <h4>{label(record.type, 'Case')}{record.trigger.code ? ` · ${label(record.trigger)}` : ''} · opened {day(record.openedOn) || '—'}{record.open ? ` · due ${day(record.dueOn) || '—'}` : ''}</h4>
        <dl className="x-kycdl">
          <div><dt>Status</dt><dd>{c('KYCCASE_STATUS', 'Case Status', record.status.label)}</dd></div>
          <div><dt>Level</dt><dd>{c('KYCCASE_DUE_LEVEL', 'Due Diligence Level', record.level.label)}</dd></div>
          <div><dt>Requirements</dt><dd><Derived name="Requirements met" how={() => coverageHow(record)}>{record.coverage.met} of {record.coverage.total} met</Derived></dd></div>
          <div><dt>{record.open ? 'Due' : 'Decided'}</dt><dd>{record.open ? c('KYCCASE_DUE_ON', 'Due On', day(record.dueOn)) : c('KYCCASE_DECIDED_ON', 'Decided On', day(record.decidedOn))}{record.overdue && <small className="x-kyc-past">overdue</small>}</dd></div>
          <div><dt>Score</dt><dd>{record.score != null ? c('KYCCASE_RISK_SCORE', 'Risk Score', String(record.score)) : <span className="x-nil">Not scored yet</span>}</dd></div>
          <div><dt>Approvals needed</dt><dd><Derived name="Approvals needed" how={() => ({ title: 'Approvals needed', value: String(record.approvalsNeeded ?? '—'), formula: 'The client\'s AML policy: approvals needed at the case\'s rating (the approved rating, else the proposed one).', rows: [{ label: 'Rating', value: label(record.approvedRating.code ? record.approvedRating : record.proposedRating), bind: caseBind(record, record.approvedRating.code ? 'KYCCASE_RISK_APPROVED' : 'KYCCASE_RISK_PROPOSED', record.approvedRating.code ? 'Approved Rating' : 'Proposed Rating') }] })}>{record.approvalsNeeded ?? '—'}</Derived></dd></div>
          {record.fundName && <div><dt>Fund</dt><dd>{record.fundId ? <a href={host.href(`/funds/${record.fundId}`)}>{record.fundName}</a> : record.fundName}</dd></div>}
          {record.runId && <div><dt>Run</dt><dd><a href={host.href(`/workflows/runs/${record.runId}`)}>Open the run</a></dd></div>}
        </dl>
      </section>
      <section>
        <h4>Risk assessment</h4>
        {scoreNow ? <RiskFactors kyc={kyc} /> : <Empty>The client has no AML policy, so the investor is not scored.</Empty>}
        {scoreNow && (
          <p className="x-kycnote">
            <Derived name="Risk score" how={() => scoreHow(kyc)}>Score {scoreNow.score} → {scoreNow.ratingLabel || scoreNow.rating}</Derived> at the As Of date
            {record.score != null && record.score !== scoreNow.score ? `; the case was scored ${record.score}` : ''}.
            {scoreNow.bands && ` Bands: ${scoreNow.bands.map((band) => `${band.from}+ ${band.rating[0]}${band.rating.slice(1).toLowerCase()}`).join(', ')}.`}
          </p>
        )}
      </section>
      <section>
        <h4>Requirements</h4>
        <Requirements kyc={kyc} record={record} />
      </section>
      <section>
        <h4>Decision</h4>
        {record.open ? (
          <p className="x-kycnote">Not decided. {record.approvalsNeeded ? `${record.approvalsNeeded} approval${record.approvalsNeeded === 1 ? '' : 's'} needed` : 'Approvals follow the policy'}{record.proposedRating.code ? `; proposed rating ${label(record.proposedRating)}` : ''}.</p>
        ) : (
          <dl className="x-kycdl">
            <div><dt>Decision</dt><dd>{c('KYCCASE_STATUS', 'Case Status', record.status.label)}</dd></div>
            <div><dt>Rating</dt><dd>{c('KYCCASE_RISK_APPROVED', 'Approved Rating', record.approvedRating.label)}</dd></div>
            <div><dt>Decided by</dt><dd>{c('KYCCASE_DECIDED_BY', 'Decided By', record.decidedBy)}</dd></div>
            <div><dt>On</dt><dd>{c('KYCCASE_DECIDED_ON', 'Decided On', day(record.decidedOn))}</dd></div>
            <div className="x-wide"><dt>Rationale</dt><dd>{c('KYCCASE_DECISION_NOTE', 'Decision Rationale', record.decisionNote)}</dd></div>
            {record.overrideReason && <div className="x-wide"><dt>Override reason</dt><dd>{c('KYCCASE_OVERRIDE_REASON', 'Override Reason', record.overrideReason)}</dd></div>}
            {record.conditions && <div className="x-wide"><dt>Conditions</dt><dd>{c('KYCCASE_CONDITIONS', 'Conditions', record.conditions)}</dd></div>}
          </dl>
        )}
      </section>
    </>
  );
}

function RiskFactors({ kyc }: { kyc: InvestorKyc }) {
  const host = useSurfaceHost();
  const factors = kyc.risk?.factors || [];
  const columns = useMemo<SurfaceGridColumn<KycRiskFactor>[]>(() => [
    { id: 'factor', header: 'Factor', value: (row) => row.label, flex: 2, minWidth: 180 },
    {
      id: 'value', header: 'Value', value: (row) => row.valueLabel || row.value, flex: 2, minWidth: 140,
      cell: (row) => <Derived name={row.label} how={() => factorHow(kyc, row)}>{row.valueLabel || row.value || '—'}{row.prohibits ? ' (prohibits)' : ''}</Derived>,
    },
    { id: 'points', header: 'Points', kind: 'number', value: (row) => row.points, minWidth: 90, cell: (row) => <Derived name={`${row.label} points`} how={() => factorHow(kyc, row)}>{row.points}</Derived> },
  ], [kyc]);
  return <host.Grid<KycRiskFactor> rows={factors} columns={columns} rowId={(row) => row.factor} height={gridHeight(factors.length)} rowHeight={40} emptyMessage="The client's policy has no risk factors." />;
}

function Requirements({ kyc, record }: { kyc: InvestorKyc; record: KycCase }) {
  const host = useSurfaceHost();
  void kyc;
  const columns = useMemo<SurfaceGridColumn<KycRequirement>[]>(() => [
    { id: 'type', header: 'Requirement', value: (row) => row.type.label, flex: 2, minWidth: 170, cell: (row) => <Bound {...requirementBind(row, 'KYCREQ_TYPE', 'Requirement')} value={row.type.label || ''}>{row.type.label || '—'}</Bound> },
    { id: 'for', header: 'For', value: (row) => row.partyName || 'Investor', flex: 2, minWidth: 150 },
    {
      id: 'status', header: 'Status', value: (row) => row.status.label, minWidth: 120,
      cell: (row) => row.status.code === 'EXPIRED' && row.storedStatus !== 'EXPIRED'
        ? <Derived name="Requirement status" how={() => ({ title: 'Expired', value: 'Expired', formula: `Stored as ${row.storedStatus || 'blank'}, but its evidence expired on ${day(row.expiresOn)}, before the As Of date, so it counts as Expired.`, rows: [{ label: 'Evidence Expires On', value: day(row.expiresOn), bind: requirementBind(row, 'KYCREQ_EXPIRES_ON', 'Evidence Expires On') }, { label: 'Status as stored', value: row.storedStatus || '—', bind: requirementBind(row, 'KYCREQ_STATUS', 'Status') }] })}><span className="x-kycst bad">Expired</span></Derived>
        : <Bound {...requirementBind(row, 'KYCREQ_STATUS', 'Status')} value={row.status.label || ''}><span className={`x-kycst ${REQ_TONE[row.status.code || ''] || ''}`}>{row.status.label || '—'}</span></Bound>,
    },
    {
      id: 'when', header: 'Verified or received', value: (row) => row.verifiedOn || row.receivedOn || row.requestedOn, minWidth: 150,
      cell: (row) => row.verifiedOn ? <Bound {...requirementBind(row, 'KYCREQ_VERIFIED_ON', 'Verified On')} value={row.verifiedOn}>{day(row.verifiedOn)}</Bound>
        : row.receivedOn ? <Bound {...requirementBind(row, 'KYCREQ_RECEIVED_ON', 'Received On')} value={row.receivedOn}>received {day(row.receivedOn)}</Bound>
          : <Bound {...requirementBind(row, 'KYCREQ_REQUESTED_ON', 'Requested On')} value={row.requestedOn || ''}>{row.requestedOn ? `requested ${day(row.requestedOn)}` : '—'}</Bound>,
    },
    {
      id: 'expires', header: 'Expires', value: (row) => row.expiresOn, minWidth: 120,
      cell: (row) => <Bound {...requirementBind(row, 'KYCREQ_EXPIRES_ON', 'Evidence Expires On')} value={row.expiresOn || ''}><span className={row.status.code === 'EXPIRED' ? 'x-kyc-past' : row.expiringSoon ? 'x-kyc-soon' : ''}>{row.expiresOn ? day(row.expiresOn) : '—'}</span></Bound>,
    },
    { id: 'rule', header: 'Required by', value: (row) => row.rule, minWidth: 130, cell: (row) => <Bound {...requirementBind(row, 'KYCREQ_RULE', 'Required By')} value={row.rule || ''}>{row.rule || '—'}</Bound> },
  ], []);
  return (
    <host.Grid<KycRequirement>
      rows={record.requirements}
      columns={columns}
      rowId={(row) => row.id}
      groupBy={{ key: (row) => (row.partyId ? 'PARTY' : 'INVESTOR'), label: (key) => (key === 'PARTY' ? 'Parties' : 'The investor'), order: ['INVESTOR', 'PARTY'] }}
      search={{ placeholder: 'Search requirements', noun: ['requirement', 'requirements'] }}
      height={gridHeight(record.requirements.length + 2)}
      rowHeight={40}
      emptyMessage="No requirements on this case."
    />
  );
}

// ---------- Parties tab ----------

const SECTION_LABEL: Record<KycTreeRow['section'], string> = { OWNERSHIP: 'Ownership', CONTROL: 'Control', SIGNATORIES: 'Signatories' };

export function PartiesTab({ kyc, partyId, onParty }: { kyc: InvestorKyc; partyId: string | null; onParty: (id: string | null) => void }) {
  const party = kyc.parties.find((one) => one.id === partyId) || null;
  const sections = (['OWNERSHIP', 'CONTROL', 'SIGNATORIES'] as const).filter((section) => kyc.ownership.tree.some((row) => row.section === section && row.key !== 'investor'));
  return (
    <div className="x-kyc">
      <nav className="x-kyctree" aria-label="Ownership and control">
        <h3>Ownership and control</h3>
        <ul role="tree">
          <li role="treeitem" aria-selected={!party}>
            <button type="button" className={!party ? 'on' : ''} onClick={() => onParty(null)}>
              <b>{kyc.investorName}</b>
              <span><Derived name="Ownership identified" how={() => identifiedHow(kyc)}>{kyc.ownership.identifiedPct == null ? 'no owners recorded' : `${pct(kyc.ownership.identifiedPct, 0)} identified`}</Derived></span>
            </button>
          </li>
        </ul>
        {sections.map((section) => (
          <div key={section}>
            {section !== 'OWNERSHIP' && <h4>{SECTION_LABEL[section]}</h4>}
            <ul role="tree">
              {kyc.ownership.tree.filter((row) => row.section === section && row.key !== 'investor').map((row) => {
                const p = row.partyId ? kyc.parties.find((one) => one.id === row.partyId) : null;
                return (
                  <li key={row.key} role="treeitem" aria-selected={!!p && p.id === party?.id} style={{ paddingLeft: `${(section === 'OWNERSHIP' ? row.depth - 1 : 0) * 14}px` }}>
                    {row.gap ? (
                      <span className="x-kycgap">
                        <Derived name="Owners not identified" how={() => identifiedHow(kyc)}>Owners not identified · {pct(row.directPct, 1)}</Derived>
                      </span>
                    ) : (
                      <button type="button" className={p && p.id === party?.id ? 'on' : ''} onClick={() => p && onParty(p.id)}>
                        <b>{row.label}{p?.beneficialOwner ? <span className="x-kycbo" title="Beneficial owner"> ★</span> : null}</b>
                        <span>
                          {row.role.label}
                          {row.directPct != null && <> · <Bound {...roleBind({ id: row.roleId!, name: `${row.label} · ${row.role.label}` }, 'KYCROLE_OWNERSHIP_PCT', 'Direct Ownership')} value={String(row.directPct)}>{pct(row.directPct, 1)} direct</Bound></>}
                          {section === 'OWNERSHIP' && p && p.effectivePct != null && p.effectivePct !== row.directPct && <> · <Derived name="Effective ownership" how={() => effectiveHow(kyc, p)}>{pct(p.effectivePct, 1)} effective</Derived></>}
                          {p && p.openHits > 0 && <span className="x-kyc-past"> · open hit</span>}
                        </span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {kyc.parties.length === 0 && <p className="x-nil">No parties recorded. Owners, controllers and signatories are added on the investor's case.</p>}
        <p className="x-legend">★ beneficial owner (at {pct(kyc.ownership.thresholdPct, 0)} or a controller)</p>
      </nav>
      <div className="da-panel x-kycpanel">
        {party ? <PartyView kyc={kyc} party={party} onParty={onParty} /> : <InvestorParties kyc={kyc} onParty={onParty} />}
      </div>
    </div>
  );
}

function InvestorParties({ kyc, onParty }: { kyc: InvestorKyc; onParty: (id: string) => void }) {
  const host = useSurfaceHost();
  const p = kyc.profile;
  const i = (code: string, attr: string, value: string | null | undefined) => <B id={kyc.investorId} name={kyc.investorName} domain="INVESTOR" code={code} attr={attr} value={value} />;
  const columns = useMemo<SurfaceGridColumn<KycParty>[]>(() => [
    { id: 'name', header: 'Party', value: (row) => row.name, flex: 2, minWidth: 180, cell: (row) => <button type="button" className="x-linkish" onClick={() => onParty(row.id)}>{row.name}{row.beneficialOwner ? ' ★' : ''}</button> },
    { id: 'kind', header: 'Kind', value: (row) => row.kind.label, minWidth: 120, cell: (row) => <Bound {...partyBind(row, 'KYCPARTY_KIND', 'Party Kind')} value={row.kind.label || ''}>{row.kind.label || '—'}</Bound> },
    { id: 'roles', header: 'Roles', value: (row) => row.roles.filter((role) => !role.end).map((role) => role.type.label).join(', '), flex: 2, minWidth: 160 },
    { id: 'effective', header: 'Effective', kind: 'number', value: (row) => row.effectivePct, minWidth: 100, cell: (row) => (row.effectivePct == null ? '—' : <Derived name="Effective ownership" how={() => effectiveHow(kyc, row)}>{pct(row.effectivePct, 1)}</Derived>) },
    { id: 'verified', header: 'Identity', value: (row) => row.verified.label, minWidth: 140, cell: (row) => <Bound {...partyBind(row, 'KYCPARTY_VERIFIED', 'Identity Verified')} value={row.verified.label || ''}>{row.verified.label || '—'}</Bound> },
    { id: 'pep', header: 'PEP', value: (row) => row.pep.label, minWidth: 120, cell: (row) => <Bound {...partyBind(row, 'KYCPARTY_PEP_CLASS', 'PEP Class')} value={row.pep.label || ''}>{row.pep.label || '—'}</Bound> },
    {
      id: 'screening', header: 'Screening', value: (row) => row.latestScreening?.outcome.label || null, minWidth: 150,
      cell: (row) => (row.latestScreening
        ? <Bound {...screeningBind({ id: row.latestScreening.id, name: `${row.name} screening` }, 'SCREEN_OUTCOME', 'Outcome')} value={row.latestScreening.outcome.label || ''}><span className={row.openHits ? 'x-kyc-past' : ''}>{row.latestScreening.outcome.label} · {day(row.latestScreening.runAt)}</span></Bound>
        : <span className="x-nil">Not screened</span>),
    },
  ], [kyc, onParty]);
  return (
    <>
      <section>
        <h4>{kyc.investorName}</h4>
        <dl className="x-kycdl">
          <div><dt>Ownership identified</dt><dd><Derived name="Ownership identified" how={() => identifiedHow(kyc)}>{kyc.ownership.identifiedPct == null ? 'No owners recorded' : pct(kyc.ownership.identifiedPct, 1)}</Derived></dd></div>
          <div><dt>Beneficial owners</dt><dd><Derived name="Beneficial owners" how={() => ownersHow(kyc)}>{kyc.ownership.beneficialOwnersVerified} of {kyc.ownership.beneficialOwners} verified</Derived>{kyc.ownership.seniorOfficialNamed && <small>senior managing official named</small>}</dd></div>
          <div><dt>Ownership layers</dt><dd><Derived name="Ownership layers" how={() => ({ title: 'Ownership layers', value: String(kyc.ownership.layers), formula: 'The longest chain of owners and controllers from the investor to a party, at the As Of date.' })}>{kyc.ownership.layers}</Derived></dd></div>
          <div><dt>Legal form</dt><dd>{i('INVESTOR_LEGAL_FORM', 'Legal Form', p.legalForm.label)}</dd></div>
          <div><dt>FATCA</dt><dd>{i('INVESTOR_FATCA_CLASS', 'FATCA Classification', p.fatca.label)}</dd></div>
          <div><dt>CRS</dt><dd>{i('INVESTOR_CRS_CLASS', 'CRS Classification', p.crs.label)}</dd></div>
          <div><dt>Eligibility</dt><dd>{i('INVESTOR_ELIGIBILITY', 'Investor Eligibility', p.eligibility.map((value) => value.label).join(', '))}</dd></div>
          <div><dt>Monitored</dt><dd>{i('INVESTOR_ONGOING_MONITORING', 'Ongoing Monitoring', p.ongoingMonitoring == null ? null : p.ongoingMonitoring ? 'Yes' : 'No')}</dd></div>
        </dl>
      </section>
      <section>
        <h4>Parties</h4>
        <host.Grid<KycParty>
          rows={kyc.parties}
          columns={columns}
          rowId={(row) => row.id}
          search={{ placeholder: 'Search parties', noun: ['party', 'parties'] }}
          height={gridHeight(kyc.parties.length + 1)}
          rowHeight={40}
          emptyMessage="No parties recorded."
        />
      </section>
    </>
  );
}

/** A restricted identity value: shown when the caller may read it, else masked with why. */
function Restricted({ party, code, attr, value }: { party: KycParty; code: string; attr: string; value: string | null }) {
  const masked = party.masked.find((one) => one.code === code);
  if (masked) return <Derived name={attr} how={() => maskedHow(attr, masked.hint)}><span className="x-masked">Restricted{masked.hint ? ` ••••${masked.hint}` : ''}</span></Derived>;
  return <B id={party.id} name={party.name} domain="KYC_PARTY" code={code} attr={attr} value={value} />;
}

function PartyView({ kyc, party, onParty }: { kyc: InvestorKyc; party: KycParty; onParty: (id: string) => void }) {
  const f = (code: string, attr: string, value: string | null | undefined) => <B id={party.id} name={party.name} domain="KYC_PARTY" code={code} attr={attr} value={value} />;
  const screenings = kyc.screenings.filter((screening) => screening.subjectId === party.id);
  const requirements = kyc.cases.flatMap((record) => record.requirements.filter((requirement) => requirement.partyId === party.id).map((requirement) => ({ record, requirement })));
  const latestByType = new Map<string, { record: KycCase; requirement: KycRequirement }>();
  for (const item of requirements) if (!latestByType.has(item.requirement.type.code || '')) latestByType.set(item.requirement.type.code || '', item);
  return (
    <>
      <section>
        <h4>{party.name} · {label(party.kind, 'Party')}</h4>
        <dl className="x-kycdl">
          <div><dt>Effective ownership</dt><dd>{party.effectivePct == null ? <span className="x-nil">No owning chain</span> : <Derived name="Effective ownership" how={() => effectiveHow(kyc, party)}>{pct(party.effectivePct, 2)}</Derived>}</dd></div>
          <div><dt>Beneficial owner</dt><dd><Derived name="Beneficial owner" how={() => beneficialHow(kyc, party)}>{party.beneficialOwner ? 'Yes' : 'No'}</Derived></dd></div>
          <div><dt>Identity</dt><dd>{f('KYCPARTY_VERIFIED', 'Identity Verified', party.verified.label)}</dd></div>
          <div><dt>PEP</dt><dd>{f('KYCPARTY_PEP_CLASS', 'PEP Class', party.pep.label)}{party.pepPosition && <small>{party.pepPosition}</small>}</dd></div>
          <div><dt>Screening</dt><dd>{party.latestScreening ? <Bound {...screeningBind({ id: party.latestScreening.id, name: `${party.name} screening` }, 'SCREEN_OUTCOME', 'Outcome')} value={party.latestScreening.outcome.label || ''}><span className={party.openHits ? 'x-kyc-past' : ''}>{party.latestScreening.outcome.label} · {day(party.latestScreening.runAt)}</span></Bound> : <span className="x-nil">Not screened</span>}</dd></div>
        </dl>
      </section>
      <section>
        <h4>Identity</h4>
        <dl className="x-kycdl">
          <div><dt>Full legal name</dt><dd>{f('KYCPARTY_LEGAL_NAME', 'Full Legal Name', party.legalName)}</dd></div>
          <div><dt>{party.naturalPerson ? 'Residence' : 'Incorporated in'}</dt><dd>{f(party.naturalPerson ? 'KYCPARTY_RESIDENCE' : 'KYCPARTY_INCORPORATED_IN', party.naturalPerson ? 'Country of Residence' : 'Country of Incorporation', party.country.label)}</dd></div>
          {party.naturalPerson && <div><dt>Nationality</dt><dd>{f('KYCPARTY_NATIONALITY', 'Nationality', party.nationalities.map((value) => value.label).join(', '))}</dd></div>}
          {party.naturalPerson && <div><dt>Date of birth</dt><dd><Restricted party={party} code="KYCPARTY_BIRTH_DATE" attr="Date of Birth" value={day(party.birthDate)} /></dd></div>}
          <div><dt>ID</dt><dd>{f('KYCPARTY_ID_TYPE', 'ID Type', party.idType.label)}</dd></div>
          <div><dt>ID number</dt><dd><Restricted party={party} code="KYCPARTY_ID_NUMBER" attr="ID Number" value={party.idNumber} /></dd></div>
          {party.naturalPerson && <div><dt>ID expires</dt><dd>{f('KYCPARTY_ID_EXPIRES_ON', 'ID Expires On', day(party.idExpiresOn))}</dd></div>}
          <div className="x-wide"><dt>Address</dt><dd><Restricted party={party} code="KYCPARTY_ADDRESS" attr="Address" value={party.address} /></dd></div>
          <div><dt>Tax ID</dt><dd><Restricted party={party} code="KYCPARTY_TAX_ID" attr="Tax ID" value={party.taxId} /></dd></div>
          {!party.naturalPerson && <div><dt>Bearer shares or nominees</dt><dd>{f('KYCPARTY_BEARER_SHARES', 'Bearer Shares or Nominees', party.bearerShares == null ? null : party.bearerShares ? 'Yes' : 'No')}</dd></div>}
        </dl>
      </section>
      <section>
        <h4>Roles in this investor</h4>
        <ul className="x-kyclist">
          {party.roles.map((role) => (
            <li key={role.id} className={role.end ? 'x-ended' : ''}>
              <Bound {...roleBind(role, 'KYCROLE_TYPE', 'Role')} value={role.type.label || ''}>{role.type.label}</Bound>
              {role.throughName ? <> of <button type="button" className="x-linkish" onClick={() => onParty(role.throughId!)}>{role.throughName}</button></> : <> of {kyc.investorName}</>}
              {role.ownershipPct != null && <> · <Bound {...roleBind(role, 'KYCROLE_OWNERSHIP_PCT', 'Direct Ownership')} value={String(role.ownershipPct)}>{pct(role.ownershipPct, 2)} direct</Bound></>}
              {role.start && <> · since <Bound {...roleBind(role, 'KYCROLE_START', 'Since')} value={role.start}>{day(role.start)}</Bound></>}
              {role.end && <> · until <Bound {...roleBind(role, 'KYCROLE_END', 'Until')} value={role.end}>{day(role.end)}</Bound></>}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h4>Evidence and screening</h4>
        <ul className="x-kyclist">
          {[...latestByType.values()].map(({ record, requirement }) => (
            <li key={requirement.id}>
              <Bound {...requirementBind(requirement, 'KYCREQ_TYPE', 'Requirement')} value={requirement.type.label || ''}>{requirement.type.label}</Bound>{' '}
              <Bound {...requirementBind(requirement, 'KYCREQ_STATUS', 'Status')} value={requirement.status.label || ''}><span className={`x-kycst ${REQ_TONE[requirement.status.code || ''] || ''}`}>{requirement.status.label}</span></Bound>
              {requirement.verifiedOn && <> {day(requirement.verifiedOn)}</>}
              {requirement.expiresOn && <> · expires <Bound {...requirementBind(requirement, 'KYCREQ_EXPIRES_ON', 'Evidence Expires On')} value={requirement.expiresOn}><span className={requirement.status.code === 'EXPIRED' ? 'x-kyc-past' : requirement.expiringSoon ? 'x-kyc-soon' : ''}>{day(requirement.expiresOn)}</span></Bound></>}
              <small> · {label(record.type, 'case')} {day(record.decidedOn || record.openedOn)}</small>
            </li>
          ))}
          {screenings.map((screening) => <ScreeningLine key={screening.id} screening={screening} />)}
          {!latestByType.size && !screenings.length && <li className="x-nil">No evidence or screening on file.</li>}
        </ul>
      </section>
    </>
  );
}

function ScreeningLine({ screening }: { screening: KycScreening }): ReactNode {
  return (
    <li>
      <Bound {...screeningBind(screening, 'SCREEN_RUN_AT', 'Screened At')} value={screening.runAt || ''}>{day(screening.runAt)}</Bound>{' '}
      <Bound {...screeningBind(screening, 'SCREEN_PROVIDER', 'Provider')} value={screening.provider.label || ''}>{screening.provider.label}</Bound>{' '}
      <Bound {...screeningBind(screening, 'SCREEN_KIND', 'Screening Kind')} value={screening.kind.label || ''}>{(screening.kind.label || '').toLowerCase()}</Bound>:{' '}
      <Bound {...screeningBind(screening, 'SCREEN_OUTCOME', 'Outcome')} value={screening.outcome.label || ''}>{screening.outcome.label}</Bound>
      {screening.hits.map((hit) => (
        <span key={hit.id}>
          {' · '}
          <Bound {...hitBind(hit, 'SCRHIT_LIST_TYPE', 'List Type')} value={hit.listType.label || ''}>{hit.listType.label}</Bound>
          {hit.listSource && <> ({hit.listSource})</>}{' '}
          <Bound {...hitBind(hit, 'SCRHIT_DISPOSITION', 'Disposition')} value={hit.disposition.label || ''}><span className={`x-kycst ${HIT_TONE[hit.disposition.code || ''] || ''}`}>{hit.disposition.label}</span></Bound>
        </span>
      ))}
    </li>
  );
}

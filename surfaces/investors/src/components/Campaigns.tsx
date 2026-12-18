'use client';

import type { ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Campaign, InvestorCampaigns, TimelineEvent } from '../lib/campaigns';
import { day, money, pct } from '../lib/format';
import { Bound, Derived, Empty, type BindTarget, type Derivation } from './common';

const KIND_LABEL: Record<TimelineEvent['kind'], string> = {
  EMAIL: 'Email', MEETING: 'Meeting', CALL: 'Call', NOTE: 'Note', TASK: 'Task', STAGE: 'Stage', TARGET: 'Target', AMOUNT: 'Amount', JOINED: 'Added',
};
const ATTR: Partial<Record<TimelineEvent['kind'], { code: string; name: string }>> = {
  STAGE: { code: 'RAISE_INV_STAGE', name: 'Stage' },
  TARGET: { code: 'RAISE_INV_ASK', name: 'Our Ask' },
  AMOUNT: { code: 'RAISE_INV_AMOUNT', name: 'Indicated or Committed' },
};

const placeBind = (c: Campaign, code: string, name: string): BindTarget | null => (c.places[0] ? { entityId: c.places[0].id, entityName: c.places[0].name, domainCode: 'RAISE_INVESTOR', code, name } : null);
const raiseBind = (c: Campaign, code: string, name: string): BindTarget => ({ entityId: c.raiseId, entityName: c.name, domainCode: 'FUNDRAISE', code, name });

/** A value on the investor's place in the campaign: bound when it has one place, added up over its places otherwise. */
function PlaceValue({ c, code, name, shown, value }: { c: Campaign; code: string; name: string; shown: string; value: string }) {
  if (c.places.length === 1) return <Bound {...placeBind(c, code, name)!} value={value}>{shown}</Bound>;
  return (
    <Derived name={name} how={() => ({ title: `${name}: ${c.name}`, value: shown, formula: `The investor is in ${c.name} through ${c.places.length} companies; this adds their ${name.toLowerCase()}.`, rows: c.places.map((place) => ({ label: place.companyName || place.name, value: place.values[code] || '—', bind: { entityId: place.id, entityName: place.name, domainCode: 'RAISE_INVESTOR', code, name } })) })}>{shown}</Derived>
  );
}

const touchesHow = (c: Campaign, title: string, events: TimelineEvent[]): Derivation => ({
  title: `${title}: ${c.name}`,
  value: String(events.length),
  formula: 'Emails, meetings, calls and notes tagged to the campaign (or to the investor\'s place in it) and with the investor, its company or a person at it, on or before the As Of date and known at the Knowledge date.',
  rows: events.slice(0, 40).map((event) => ({ label: event.title, sub: `${KIND_LABEL[event.kind]}${event.with.length ? ` with ${event.with.join(', ')}` : ''}`, value: day(event.at) })),
  more: Math.max(0, events.length - 40),
});

const eventHow = (c: Campaign, event: TimelineEvent): Derivation => ({
  title: `${KIND_LABEL[event.kind]}: ${event.title}`,
  value: day(event.at),
  formula: event.interactionId
    ? `A CRM ${KIND_LABEL[event.kind].toLowerCase()} tagged to ${c.name} and with the investor. It is on the investor's timeline because it is both.`
    : `The day the investor's place in ${c.name} was first recorded.`,
  rows: [
    { label: 'When', value: day(event.at) },
    ...(event.with.length ? [{ label: 'With', value: event.with.join(', ') }] : []),
    ...(event.ours.length ? [{ label: 'Our side', value: event.ours.join(', ') }] : []),
    ...(event.direction ? [{ label: 'Direction', value: event.direction.toLowerCase() }] : []),
    ...(event.detail ? [{ label: 'Says', value: event.detail }] : []),
    ...(event.by ? [{ label: 'Recorded by', value: event.by }] : []),
    { label: 'Campaign', value: c.name, bind: raiseBind(c, 'RAISE_STATUS', 'Status') },
  ],
});

/** One event: a change of a value on the investor's place opens that value's sources; anything else opens what it is. */
function EventValue({ c, event, children }: { c: Campaign; event: TimelineEvent; children: ReactNode }) {
  const attr = ATTR[event.kind];
  const bind = attr ? placeBind(c, attr.code, attr.name) : null;
  if (bind) return <Bound {...bind} value={event.title}>{children}</Bound>;
  return <Derived name={`${KIND_LABEL[event.kind]} on ${day(event.at)}`} how={() => eventHow(c, event)}>{children}</Derived>;
}

function Timeline({ c }: { c: Campaign }) {
  if (!c.timeline.length) return <Empty>Nothing yet. Activity shows here once it is tagged to {c.name} in the CRM and is with the investor or someone at it.</Empty>;
  return (
    <ol className="x-tl" aria-label={`${c.name} timeline`}>
      {c.timeline.map((event, index) => (
        <li key={`${event.at}-${event.kind}-${index}`} className={`x-tl-${event.interactionId ? 'touch' : 'change'}`}>
          <span className="x-tl-day"><EventValue c={c} event={event}>{day(event.at)}</EventValue></span>
          <span className={`x-tl-kind k-${event.kind.toLowerCase()}`}>{KIND_LABEL[event.kind]}</span>
          <div className="x-tl-body">
            <b><EventValue c={c} event={event}>{event.title}</EventValue>{event.open && <span className="x-tag">Open</span>}</b>
            {(event.with.length > 0 || event.ours.length > 0) && (
              <small>
                <EventValue c={c} event={event}>{[event.with.length ? `With ${event.with.join(', ')}` : '', event.ours.length ? `our side ${event.ours.join(', ')}` : ''].filter(Boolean).join('; ')}</EventValue>
              </small>
            )}
            {event.detail && <small className="x-tl-said"><EventValue c={c} event={event}>{event.detail}</EventValue></small>}
            {event.by && !event.interactionId && <small><EventValue c={c} event={event}>Recorded by {event.by}</EventValue></small>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Standing({ c, investorName }: { c: Campaign; investorName: string }) {
  const host = useSurfaceHost();
  const firstClose = raiseBind(c, 'RAISE_FIRST_CLOSE', 'First Close');
  return (
    <dl className="x-kycdl">
      <div><dt>Stage</dt><dd><PlaceValue c={c} code="RAISE_INV_STAGE" name="Stage" value={c.stage?.code || ''} shown={c.stage?.label || 'No stage'} /></dd></div>
      <div><dt>Target</dt><dd><PlaceValue c={c} code="RAISE_INV_ASK" name="Our Ask" value={String(c.target)} shown={c.target ? money(c.target) : 'Not set'} /><small>what we are asking {investorName} for</small></dd></div>
      <div><dt>Indicated or committed</dt><dd><PlaceValue c={c} code="RAISE_INV_AMOUNT" name="Indicated or Committed" value={String(c.amount)} shown={money(c.amount)} />{c.target > 0 && <small><Derived name="Of target" how={() => ({ title: 'Indicated or committed of target', value: pct((c.amount / c.target) * 100, 0), formula: 'What the investor has soft circled or committed over the target we set for it.', rows: [{ label: 'Indicated or committed', value: money(c.amount), bind: placeBind(c, 'RAISE_INV_AMOUNT', 'Indicated or Committed') || undefined }, { label: 'Target', value: money(c.target), bind: placeBind(c, 'RAISE_INV_ASK', 'Our Ask') || undefined }] })}>{pct((c.amount / c.target) * 100, 0)} of target</Derived></small>}</dd></div>
      <div><dt>Weighted</dt><dd><Derived name="Weighted" how={() => ({ title: `Weighted: ${investorName} in ${c.name}`, value: money(c.weighted), formula: 'The amount indicated or committed (the target while that is zero) times the probability of the investor\'s stage, from the campaign stage list.', rows: [{ label: c.amount ? 'Indicated or committed' : 'Target', value: money(c.amount || c.target), bind: placeBind(c, c.amount ? 'RAISE_INV_AMOUNT' : 'RAISE_INV_ASK', c.amount ? 'Indicated or Committed' : 'Our Ask') || undefined }, { label: `${c.stage?.label || 'No stage'} probability`, value: pct((c.stage?.probability ?? 0) * 100, 0), bind: placeBind(c, 'RAISE_INV_STAGE', 'Stage') || undefined }] })}>{money(c.weighted)}</Derived></dd></div>
      <div><dt>Campaign target</dt><dd>{c.raiseTarget != null ? <Bound {...raiseBind(c, 'RAISE_TARGET', 'Target')} value={String(c.raiseTarget)}>{money(c.raiseTarget)}</Bound> : <span className="x-nil">Not set</span>}{c.shareOfRaiseTarget != null && <small><Derived name="Share of the campaign target" how={() => ({ title: `${investorName}'s share of ${c.name}`, value: pct(c.shareOfRaiseTarget! * 100), formula: 'The investor\'s amount indicated or committed (its target while that is zero) over the campaign\'s target.', rows: [{ label: c.amount ? 'Indicated or committed' : 'Target', value: money(c.amount || c.target) }, { label: 'Campaign target', value: money(c.raiseTarget), bind: raiseBind(c, 'RAISE_TARGET', 'Target') }] })}>{pct(c.shareOfRaiseTarget * 100)} of it from {investorName}</Derived></small>}</dd></div>
      <div><dt>Campaign so far</dt><dd><Derived name="Campaign indicated" how={() => ({ title: `${c.name}: indicated`, value: money(c.campaign.indicated), formula: 'Amounts at soft circle, committed and closed across every investor in the campaign, against its target.', rows: [{ label: 'Investors in it', value: String(c.campaign.investors) }, { label: 'Targeted (our asks)', value: money(c.campaign.targeted) }, { label: 'Indicated', value: money(c.campaign.indicated) }, { label: 'Committed', value: money(c.campaign.committed) }, { label: 'Target', value: money(c.raiseTarget), bind: raiseBind(c, 'RAISE_TARGET', 'Target') }] })}>{money(c.campaign.indicated)} indicated</Derived><small>{c.campaign.pctOfTarget != null ? `${pct(c.campaign.pctOfTarget * 100, 0)} of target, ` : ''}{c.campaign.investors} investors</small></dd></div>
      <div><dt>First close</dt><dd>{c.firstClose ? <Bound {...firstClose} value={c.firstClose}>{day(c.firstClose)}</Bound> : <span className="x-nil">Not set</span>}{c.daysToFirstClose != null && <small><Derived name="Days to first close" how={() => ({ title: 'Days to first close', value: String(c.daysToFirstClose), formula: 'Days from the As Of date to the first close.', rows: [{ label: 'First Close', value: day(c.firstClose), bind: firstClose }] })}>{c.daysToFirstClose >= 0 ? `${c.daysToFirstClose} days away` : `${-c.daysToFirstClose} days ago`}</Derived></small>}</dd></div>
      <div><dt>Status</dt><dd>{c.status ? <Bound {...raiseBind(c, 'RAISE_STATUS', 'Status')} value={c.status.code}>{c.status.label}</Bound> : <span className="x-nil">No status</span>}</dd></div>
      <div><dt>Raising for</dt><dd>{c.fundId ? <a href={host.href(`/funds/${c.fundId}/overview`)}>{c.fundName}</a> : <span className="x-nil">No fund linked yet</span>}</dd></div>
      <div><dt>Led by</dt><dd>{c.owner ? <Bound {...raiseBind(c, 'RAISE_OWNER', 'Owner')} value={c.owner}>{c.owner}</Bound> : <span className="x-nil">Nobody yet</span>}</dd></div>
      <div><dt>Touches</dt><dd><Derived name="Touches" how={() => touchesHow(c, 'Touches', c.timeline.filter((event) => ['EMAIL', 'MEETING', 'CALL', 'NOTE'].includes(event.kind)))}>{c.touches}</Derived><small>{c.lastTouch ? `last ${day(c.lastTouch)}` : 'none yet'}{c.openTasks ? `, ${c.openTasks} open task${c.openTasks === 1 ? '' : 's'}` : ''}</small></dd></div>
      {c.note && <div className="x-wide"><dt>Note</dt><dd><PlaceValue c={c} code="RAISE_INV_NOTE" name="Note" value={c.note} shown={c.note} /></dd></div>}
    </dl>
  );
}

export function CampaignsTab({ data, raiseId, onRaise }: { data: InvestorCampaigns; raiseId: string | null; onRaise: (id: string | null) => void }) {
  const host = useSurfaceHost();
  const chosen = data.campaigns.find((row) => row.raiseId === raiseId) || data.campaigns[0] || null;
  const crm = (item?: string) => host.href(`/s/crm${item ? `?item=${encodeURIComponent(item)}` : '?tab=fundraising'}`);
  if (data.noCompany) {
    return <Empty>{data.investorName} has no company in the CRM yet, so it is in no campaign. Link the investor to its company on the record, or add it in the CRM under Setup.</Empty>;
  }
  if (!data.campaigns.length) {
    return (
      <Empty>
        {data.investorName} is in no fundraising campaign. Add it to a raise in the <a href={crm()}>CRM, Fundraising closes</a>.
        {data.untagged.count > 0 && <> {data.untagged.count} {data.untagged.count === 1 ? 'touch with it is' : 'touches with it are'} tagged to no campaign.</>}
      </Empty>
    );
  }
  return (
    <div className="x-kyc">
      <nav className="x-kyctree" aria-label="Campaigns">
        <h3>Campaigns</h3>
        <ul role="tree">
          {data.campaigns.map((c) => (
            <li key={c.raiseId} role="treeitem" aria-selected={c.raiseId === chosen?.raiseId}>
              <button type="button" className={c.raiseId === chosen?.raiseId ? 'on' : ''} onClick={() => onRaise(c.raiseId === data.campaigns[0]?.raiseId ? null : c.raiseId)}>
                <b>{c.name}</b>
                <span>
                  <PlaceValue c={c} code="RAISE_INV_STAGE" name="Stage" value={c.stage?.code || ''} shown={c.stage?.label || 'No stage'} />
                  {' · '}
                  <PlaceValue c={c} code="RAISE_INV_ASK" name="Our Ask" value={String(c.target)} shown={c.target ? `${money(c.target)} target` : 'no target'} />
                  {c.done && c.status ? <> · <Bound {...raiseBind(c, 'RAISE_STATUS', 'Status')} value={c.status.code}>{c.status.label.toLowerCase()}</Bound></> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {data.untagged.count > 0 && (
          <p className="x-kycnote">
            <Derived name="Untagged touches" how={() => ({ title: `Touches with ${data.investorName} tagged to no campaign`, value: String(data.untagged.count), formula: 'Emails, meetings, calls and notes with the investor, its company or a person at it that are tagged to none of its campaigns. They show on no campaign\'s timeline until they are tagged in the CRM.', rows: data.untagged.last ? [{ label: 'Latest', value: day(data.untagged.last) }] : [] })}>{data.untagged.count} {data.untagged.count === 1 ? 'touch' : 'touches'}</Derived> with it {data.untagged.count === 1 ? 'is' : 'are'} tagged to no campaign.
          </p>
        )}
      </nav>
      {chosen && (
        <div className="da-panel x-kycpanel">
          <section>
            <h4>Where {data.investorName} stands in {chosen.name}</h4>
            <Standing c={chosen} investorName={data.investorName} />
            <p className="x-kycnote"><a href={crm(`raise:${chosen.raiseId}`)}>Open the campaign in the CRM</a> to change the stage, target or amount, or to tag activity to it.</p>
          </section>
          <section>
            <h4>Timeline</h4>
            <Timeline c={chosen} />
          </section>
        </div>
      )}
    </div>
  );
}

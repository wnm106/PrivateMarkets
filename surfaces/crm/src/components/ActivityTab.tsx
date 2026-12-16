'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { loadInteraction, removeInteraction, saveInteraction, searchActivity, type CrmInteraction, type InteractionDetail, type SearchHit } from '../lib/data';
import { dayOf, fmtCount, fmtDay, KIND_LABEL, PARTY_LABEL } from '../lib/format';
import { Ctx, TOUCH_KINDS, type Scope } from '../lib/view';
import { Derived, Facts, Section, Spinner } from './common';
import { interactionHow, listHow } from './how';

const KINDS = ['NOTE', 'CALL', 'MEETING', 'EMAIL', 'TASK'] as const;
const today = () => new Date().toISOString().slice(0, 10);

/** Every email, meeting, call, note and task with what is chosen, newest first, and logging a new one. */
export function ActivityTab({ ctx, scope, editable, onSaved, onSelect }: {
  ctx: Ctx; scope: Scope; editable: boolean; onSaved: () => void; onSelect: (item: string) => void;
}) {
  const host = useSurfaceHost();
  const all = useMemo(() => ctx.activityFor(scope), [ctx, scope]);
  const [kind, setKind] = useState('');
  const [logging, setLogging] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const shown = kind ? all.filter((i) => i.kind === kind) : all;
  const touches = all.filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind));
  const tasks = all.filter((i) => i.kind === 'TASK' && !i.doneAt);
  const nextDue = tasks.map((t) => t.dueOn).filter((d): d is string => Boolean(d)).sort()[0] ?? null;
  const windowFact = (days: number) => {
    const list = ctx.within(touches, days);
    return (
      <Derived name={`Touches in ${days} days`} how={() => listHow(ctx, `Touches in the last ${days} days`, fmtCount(list.length), `Emails, meetings, calls and notes with ${ctx.scopeLabel(scope)} dated in the ${days} days to the As Of date (${fmtDay(ctx.asOf)}).`, list)}>
        {fmtCount(list.length)}
      </Derived>
    );
  };

  const search = async () => {
    if (!query.trim()) { setHits(null); return; }
    setSearching(true); setSearchError(null);
    const r = await searchActivity(host, query.trim());
    setSearching(false);
    setSearchError(r.error);
    setHits(r.hits);
  };

  return (
    <>
      <Facts items={[
        { label: 'Last 30 days', value: windowFact(30) },
        { label: 'Last 90 days', value: windowFact(90) },
        { label: 'Last 365 days', value: windowFact(365) },
        { label: 'Open tasks', value: <Derived name="Open tasks" how={() => listHow(ctx, 'Open tasks', fmtCount(tasks.length), 'Tasks with no done date.', tasks)}>{fmtCount(tasks.length)}</Derived>, note: nextDue ? `next due ${fmtDay(nextDue)}` : undefined },
      ]} />
      <div className="x-toolbar">
        <label>Kind
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All</option>
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>
        {scope.kind === 'firm' && (
          <form className="x-inline" onSubmit={(e) => { e.preventDefault(); void search(); }}>
            <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); if (!e.target.value) setHits(null); }} placeholder="Search emails and notes" aria-label="Search emails and notes" />
            <button className="btn btn-sm" type="submit" disabled={searching}>{searching ? <><Spinner />Searching…</> : 'Search'}</button>
          </form>
        )}
        {editable && <button className="btn btn-sm btn-primary x-push" onClick={() => setLogging((v) => !v)}>{logging ? 'Close' : 'Log activity'}</button>}
      </div>
      {logging && <LogForm ctx={ctx} scope={scope} onDone={() => { setLogging(false); onSaved(); }} />}
      {searchError && <div className="x-error" role="alert">The search failed: {searchError}</div>}
      {hits && (
        <Section title={`Search: ${hits.length} found`} aside="Subject and body, newest first">
          {hits.length ? <ul className="x-acts-list">{hits.map((h) => <HitRow key={h.id} ctx={ctx} hit={h} />)}</ul> : <p className="x-empty">Nothing has those words.</p>}
        </Section>
      )}
      <Section title={`${kind ? KIND_LABEL[kind] : 'Activity'} with ${ctx.scopeLabel(scope)}`} aside={`${fmtCount(shown.length)} since ${fmtDay(ctx.book.activityFrom)}`}>
        {shown.length
          ? <ul className="x-acts-list">{shown.slice(0, 200).map((i) => <ActivityRow key={i.id} ctx={ctx} item={i} editable={editable} onSaved={onSaved} onSelect={onSelect} />)}</ul>
          : <p className="x-empty">Nothing logged{kind ? ` of this kind` : ''} since {fmtDay(ctx.book.activityFrom)}.</p>}
        {shown.length > 200 && <p className="x-note x-pad">The newest 200 are listed; choose a Kind to see others.</p>}
      </Section>
    </>
  );
}

function Who({ ctx, item, onSelect }: { ctx: Ctx; item: CrmInteraction; onSelect: (item: string) => void }) {
  const named = item.parties.filter((p) => !p.internal);
  const seen = new Set<string>();
  const parts = named.filter((p) => { const k = p.entityId || p.address || p.name || ''; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 6);
  return (
    <span className="x-with">
      {parts.map((p, n) => {
        const name = ctx.partyName(p);
        const item = p.entityId && ctx.company.has(p.entityId) ? `company:${p.entityId}` : p.entityId && ctx.contact.has(p.entityId) ? `contact:${p.entityId}` : null;
        return <span key={n}>{n > 0 && ', '}{item ? <button type="button" className="x-linkbtn" onClick={() => onSelect(item)}>{name}</button> : <span title="Not a contact yet">{name}</span>}</span>;
      })}
      {named.length > parts.length && ` +${named.length - parts.length}`}
    </span>
  );
}

function ActivityRow({ ctx, item, editable, onSaved, onSelect }: { ctx: Ctx; item: CrmInteraction; editable: boolean; onSaved: () => void; onSelect: (item: string) => void }) {
  const host = useSurfaceHost();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<InteractionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && !detail) {
      const r = await loadInteraction(host, item.id);
      setDetail(r.detail); setError(r.error);
    }
  };
  const done = async () => {
    setBusy(true);
    const r = await saveInteraction(host, { id: item.id, kind: item.kind, subject: item.subject, occurredAt: item.occurredAt, done: true });
    setBusy(false);
    if (r.error) setError(r.error); else onSaved();
  };
  const remove = async () => {
    setBusy(true);
    const r = await removeInteraction(host, item.id);
    setBusy(false);
    if (r.error) setError(r.error); else onSaved();
  };
  const sub = [
    item.direction === 'INBOUND' ? 'from them' : item.direction === 'OUTBOUND' ? 'from us' : null,
    item.source === 'OUTLOOK' ? 'Outlook' : null,
    item.kind === 'TASK' ? (item.doneAt ? `done ${fmtDay(dayOf(item.doneAt))}` : item.dueOn ? `due ${fmtDay(item.dueOn)}` : 'open') : null,
    item.attachments ? `${item.attachments} file${item.attachments === 1 ? '' : 's'}` : null,
    item.private ? 'private' : null,
    item.location,
  ].filter(Boolean).join(' · ');
  return (
    <li className="x-act">
      <div className="x-acthead">
        <span className="x-when"><Derived name="When" how={() => interactionHow(ctx, item)}>{fmtDay(dayOf(item.occurredAt))}</Derived></span>
        <span><span className={`x-kind k-${item.kind}`}>{KIND_LABEL[item.kind] ?? item.kind}</span></span>
        <span className="x-subj">
          <button type="button" className="x-linkbtn" aria-expanded={open} onClick={() => void toggle()} onContextMenu={(e) => e.preventDefault()}>
            <Derived name="Subject" how={() => interactionHow(ctx, item)}>{item.subject || '(no subject)'}</Derived>
          </button>
          {sub && <small>{sub}</small>}
          {!open && item.snippet && <small>{item.snippet}</small>}
        </span>
        <Who ctx={ctx} item={item} onSelect={onSelect} />
      </div>
      {open && (
        <div className="x-detail">
          {error && <div className="x-error" role="alert">{error}</div>}
          {!detail && !error && <span role="status"><Spinner />Reading…</span>}
          {detail && (
            <>
              <div className="x-chips">
                {detail.parties.map((p, n) => <span key={n} className="x-tag" title={p.address || undefined}>{PARTY_LABEL[p.role] ?? p.role}: {ctx.partyName(p)}{p.internal ? ' (us)' : ''}</span>)}
              </div>
              {detail.bodyText ? <pre className="x-body">{detail.bodyText}</pre> : <p className="x-note">No notes written.</p>}
              {detail.attachments.length > 0 && <p className="x-note">Files: {detail.attachments.map((a) => a.fileName).join(', ')}{detail.attachments.some((a) => a.documentId) ? ' (also filed under Documents on the records tagged)' : ''}</p>}
              {editable && (
                <div className="x-acts">
                  {item.kind === 'TASK' && !item.doneAt && <button className="btn btn-sm" disabled={busy} onClick={() => void done()}>Mark done</button>}
                  {!confirm
                    ? <button className="btn btn-sm" disabled={busy} onClick={() => setConfirm(true)}>Remove</button>
                    : <><button className="btn btn-sm btn-danger" disabled={busy} onClick={() => void remove()}>Remove it from the record</button><button className="btn btn-sm" onClick={() => setConfirm(false)}>Keep</button></>}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function HitRow({ ctx, hit }: { ctx: Ctx; hit: SearchHit }) {
  const item = ctx.book.interactions.find((i) => i.id === hit.id);
  // ts_headline marks the words with <b>; nothing else from the body is read as markup.
  const parts = hit.headline.split(/(<b>.*?<\/b>)/g).map((part, n) => (/^<b>/.test(part) ? <b key={n}>{part.replace(/<\/?b>/g, '')}</b> : <span key={n}>{part}</span>));
  return (
    <li className="x-act">
      <div className="x-acthead">
        <span className="x-when">{item ? <Derived name="When" how={() => interactionHow(ctx, item)}>{fmtDay(dayOf(hit.occurredAt))}</Derived> : fmtDay(dayOf(hit.occurredAt))}</span>
        <span><span className={`x-kind k-${hit.kind}`}>{KIND_LABEL[hit.kind] ?? hit.kind}</span></span>
        <span className="x-subj"><b>{hit.subject || '(no subject)'}</b><small className="x-hit">{parts}</small></span>
        <span className="x-with">{hit.parties.filter((p) => !p.internal).slice(0, 5).map((p) => ctx.partyName(p)).join(', ')}</span>
      </div>
    </li>
  );
}

/** Log an email, meeting, call, note or task, tagged to the people and companies ticked. */
function LogForm({ ctx, scope, onDone }: { ctx: Ctx; scope: Scope; onDone: () => void }) {
  const host = useSurfaceHost();
  const companyId = scope.kind === 'company' ? scope.id : scope.kind === 'contact' ? ctx.mainAffiliation(scope.id)?.companyId ?? null : null;
  const near = companyId ? ctx.people(companyId, true).map((a) => a.contactId).filter((id): id is string => Boolean(id && ctx.contact.has(id))) : [];
  const [kind, setKind] = useState<string>('NOTE');
  const [subject, setSubject] = useState('');
  const [date, setDate] = useState(today());
  const [due, setDue] = useState('');
  const [direction, setDirection] = useState('OUTBOUND');
  const [location, setLocation] = useState('');
  const [body, setBody] = useState('');
  const [priv, setPriv] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set([...(scope.kind === 'contact' ? [scope.id] : []), ...(companyId ? [companyId] : [])]));
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = useMemo(() => [
    ...ctx.book.companies.map((c) => ({ id: c.id, label: `${c.name} (company)` })),
    ...ctx.book.contacts.map((c) => ({ id: c.id, label: `${c.name}${ctx.mainAffiliation(c.id)?.companyId ? `, ${ctx.nameOf(ctx.mainAffiliation(c.id)?.companyId)}` : ''}` })),
  ].filter((o) => !picked.has(o.id)).sort((a, b) => a.label.localeCompare(b.label)), [ctx, picked]);
  const pickable = [...new Set([...(companyId ? [companyId] : []), ...near, ...picked])];
  const flip = (id: string) => setPicked((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });

  const save = async () => {
    if (!subject.trim()) { setError('Write a subject.'); return; }
    if (!picked.size) { setError('Tick at least one person or company it was with.'); return; }
    setBusy(true); setError(null);
    const r = await saveInteraction(host, {
      kind, subject: subject.trim(), occurredAt: `${date}T12:00:00Z`, bodyText: body.trim() || null, private: priv,
      direction: kind === 'EMAIL' ? direction : null, location: kind === 'MEETING' ? location.trim() || null : null, dueOn: kind === 'TASK' ? due || null : null,
      parties: [...picked].map((id) => ({ entityId: id, role: kind === 'MEETING' && ctx.contact.has(id) ? 'ATTENDEE' : 'TAGGED' })),
    });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onDone();
  };

  return (
    <Section title="Log activity">
      <div className="x-formgrid">
        <label>Kind
          <select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
        </label>
        <label className="x-wide">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="What it was about" /></label>
        <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        {kind === 'TASK' && <label>Due<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>}
        {kind === 'EMAIL' && <label>Direction<select value={direction} onChange={(e) => setDirection(e.target.value)}><option value="OUTBOUND">From us</option><option value="INBOUND">From them</option></select></label>}
        {kind === 'MEETING' && <label>Where<input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Their office, video call…" /></label>}
        <label className="x-wide">Notes<textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="What was said, what was agreed, what happens next" /></label>
        <div className="x-wide">
          <span className="x-label">With</span>
          <div className="x-pick">
            {pickable.map((id) => <label key={id}><input type="checkbox" checked={picked.has(id)} onChange={() => flip(id)} />{ctx.nameOf(id)}{ctx.company.has(id) ? ' (company)' : ''}</label>)}
          </div>
        </div>
        <label>Add someone
          <select value={extra} onChange={(e) => { if (e.target.value) { flip(e.target.value); setExtra(''); } }}>
            <option value="">Choose a person or company…</option>
            {others.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        <label className="x-pick"><span><input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> Private (only I see it)</span></label>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="x-acts">
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>{busy ? <><Spinner />Saving…</> : 'Save'}</button>
        <button className="btn btn-sm" onClick={onDone} disabled={busy}>Cancel</button>
      </div>
    </Section>
  );
}

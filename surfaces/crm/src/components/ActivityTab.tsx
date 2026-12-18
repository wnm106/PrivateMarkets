'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { loadInteraction, removeInteraction, saveInteraction, searchActivity, tagInteraction, type CrmInteraction, type InteractionDetail, type SearchHit } from '../lib/data';
import { dayOf, fmtCount, fmtDay, KIND_LABEL, PARTY_LABEL } from '../lib/format';
import { collapseThreads } from '../lib/metrics';
import { Ctx, TOUCH_KINDS, weekOf, type Filters, type Scope } from '../lib/view';
import { Derived, Section, Spinner, Tiles } from './common';
import { interactionHow, listHow } from './how';
import { SignalRow } from './Coverage';

const KINDS = ['EMAIL', 'CALL', 'MEETING', 'NOTE', 'TASK'] as const;
const LOG_KINDS = ['NOTE', 'CALL', 'MEETING', 'EMAIL', 'TASK'] as const;
const today = () => new Date().toISOString().slice(0, 10);
const UNTAGGED = 'untagged';

interface Props {
  ctx: Ctx; scope: Scope; filters: Filters; editable: boolean; onSaved: () => void; onSelect: (key: string) => void;
  /** The list to show instead of what the scope holds (a deal's or raise's communications). */
  list?: CrmInteraction[];
  /** Hide the side column of tasks and signals. */
  plain?: boolean;
  /** Tag a new log to this deal or raise. */
  tagTo?: string | null;
}

/** Every email, meeting, call, note and task with what is chosen, grouped by week, with tags, tasks and signals. */
export function ActivityTab({ ctx, scope, filters, editable, onSaved, onSelect, list, plain, tagTo }: Props) {
  const host = useSurfaceHost();
  const all = useMemo(() => list ?? ctx.activityFor(scope, filters), [ctx, scope, filters, list]);
  const [kind, setKind] = host.useQueryParam('kind');
  const [tagParam, setTag] = host.useQueryParam('tag');
  const [dups, setDups] = host.useQueryParam('threads');
  const collapse = dups !== 'all';
  const [text, setText] = useState('');
  const [logging, setLogging] = useState(false);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const term = text.trim().toLowerCase();
  const shown = all.filter((i) => (!kind || i.kind === kind)
    && (!tagParam || (tagParam === UNTAGGED ? i.kind !== 'TASK' && !ctx.tagsOf(i).length : ctx.tagsOf(i).some((t) => t.id === tagParam)))
    && (!term || `${i.subject} ${i.snippet} ${ctx.withWhom(i).join(' ')}`.toLowerCase().includes(term)));
  const groups = collapse ? collapseThreads(shown) : shown.map((i) => ({ key: i.id, items: [i] }));
  const touches = all.filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind));
  const tasks = all.filter((i) => i.kind === 'TASK' && !i.doneAt);
  const nextDue = tasks.map((t) => t.dueOn).filter((d): d is string => Boolean(d)).sort()[0] ?? null;
  const signals = ctx.signals().filter((s) => s.status === 'NEW' && all.some((i) => i.id === s.interactionId)).slice(0, 6);
  const tagOptions = [...ctx.crmDeals().filter((d) => ctx.dealOpen(d)).map((d) => ({ id: d.id, label: `Deal: ${d.name}` })), ...(ctx.book.raises || []).map((r) => ({ id: r.id, label: `Raise: ${r.name}` }))];
  const windowFact = (days: number) => {
    const l = ctx.within(touches, days);
    return <Derived name={`Touches in ${days} days`} how={() => listHow(ctx, `Touches in the last ${days} days`, fmtCount(l.length), `Emails, meetings, calls and notes with ${ctx.scopeLabel(scope)} dated in the ${days} days to the As Of date (${fmtDay(ctx.asOf)}).`, l)}>{fmtCount(l.length)}</Derived>;
  };
  const search = async () => {
    if (!text.trim()) { setHits(null); return; }
    setSearching(true); setSearchError(null);
    const r = await searchActivity(host, text.trim());
    setSearching(false);
    setSearchError(r.error);
    setHits(r.hits);
  };
  let week = '';
  const body = (
    <>
      <Section title="Activity" aside={`${fmtCount(shown.length)} since ${fmtDay(ctx.book.activityFrom)}`}>
        {groups.length ? (
          <ul className="x-acts-list">
            {groups.slice(0, 200).map((g) => {
              const w = weekOf(dayOf(g.items[0].occurredAt), ctx.asOf);
              const head = w !== week ? (week = w) : null;
              return [
                head && <li key={`w-${w}`} className="x-week">{w}</li>,
                <ActivityRow key={g.key} ctx={ctx} items={g.items} editable={editable} tagOptions={tagOptions} onSaved={onSaved} onSelect={onSelect} />,
              ];
            })}
          </ul>
        ) : <p className="x-empty">Nothing logged{kind || tagParam || term ? ' that matches' : ''} since {fmtDay(ctx.book.activityFrom)}.</p>}
        {groups.length > 200 && <p className="x-note x-pad">The newest 200 are listed; choose a kind or a tag to see others.</p>}
      </Section>
    </>
  );
  return (
    <>
      <Tiles items={[
        { key: '30', label: 'Last 30 days', value: windowFact(30) },
        { key: '90', label: 'Last 90 days', value: windowFact(90) },
        { key: '365', label: 'Last 365 days', value: windowFact(365) },
        { key: 'tasks', label: 'Open tasks', value: <Derived name="Open tasks" how={() => listHow(ctx, 'Open tasks', fmtCount(tasks.length), 'Tasks with no done date.', tasks)}>{fmtCount(tasks.length)}</Derived>, note: nextDue ? `next due ${fmtDay(nextDue)}` : undefined },
      ]} />
      <div className="x-toolbar">
        <div className="x-pills" role="radiogroup" aria-label="Kind">
          <button type="button" role="radio" aria-checked={!kind} className={!kind ? 'on' : ''} onClick={() => setKind(null)}>All</button>
          {KINDS.map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(kind === k ? null : k)}>{KIND_LABEL[k]}</button>)}
        </div>
        {!list && (
          <label>Tag
            <select value={tagParam ?? ''} onChange={(e) => setTag(e.target.value || null)}>
              <option value="">All</option>
              <option value={UNTAGGED}>Untagged</option>
              {tagOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </label>
        )}
        <form className="x-inline" onSubmit={(e) => { e.preventDefault(); if (scope.kind === 'firm' && !list) void search(); }}>
          <input type="search" value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value) setHits(null); }} placeholder={scope.kind === 'firm' && !list ? 'Search; Enter searches bodies too' : 'Search'} aria-label="Search activity" />
          {searching && <Spinner />}
        </form>
        <label><input type="checkbox" checked={collapse} onChange={(e) => setDups(e.target.checked ? null : 'all')} /> Collapse duplicate threads</label>
        {editable && <button className="btn btn-sm btn-primary x-push" onClick={() => setLogging((v) => !v)}>{logging ? 'Close' : 'Log activity'}</button>}
      </div>
      {logging && <LogForm ctx={ctx} scope={scope} tagOptions={tagOptions} tagTo={tagTo ?? null} onDone={() => { setLogging(false); onSaved(); }} />}
      {searchError && <div className="x-error" role="alert">The search failed: {searchError}</div>}
      {hits && (
        <Section title="Found in bodies" aside="Subject and body, newest first">
          {hits.length ? <ul className="x-acts-list">{hits.map((h) => <HitRow key={h.id} ctx={ctx} hit={h} />)}</ul> : <p className="x-empty">Nothing has those words.</p>}
        </Section>
      )}
      {plain ? body : (
        <div className="x-split">
          <div className="x-main">{body}</div>
          <aside className="x-side">
            <Section title="Tasks">
              {tasks.length ? <ul className="x-tasks">{tasks.slice(0, 20).map((t) => <TaskRow key={t.id} ctx={ctx} item={t} editable={editable} onSaved={onSaved} />)}</ul> : <p className="x-empty">No open task.</p>}
            </Section>
            <Section title="Signals">
              {signals.length ? <ul className="x-signals">{signals.map((s) => <SignalRow key={`${s.interactionId}|${s.type}`} ctx={ctx} s={s} editable={editable} onSaved={onSaved} onSelect={onSelect} />)}</ul> : <p className="x-empty">No open signal.</p>}
            </Section>
          </aside>
        </div>
      )}
    </>
  );
}

function TaskRow({ ctx, item, editable, onSaved }: { ctx: Ctx; item: CrmInteraction; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const [busy, setBusy] = useState(false);
  const done = async () => {
    setBusy(true);
    const r = await saveInteraction(host, { id: item.id, kind: item.kind, subject: item.subject, occurredAt: item.occurredAt, done: true });
    setBusy(false);
    if (!r.error) onSaved();
  };
  const late = item.dueOn && item.dueOn < ctx.asOf;
  return (
    <li className="x-task">
      <label>
        <input type="checkbox" disabled={!editable || busy} checked={false} onChange={() => void done()} aria-label={`Mark ${item.subject} done`} />
        <span><Derived name="Task" how={() => interactionHow(ctx, item)}>{item.subject}</Derived>
          <small className={late ? 'x-dn' : undefined}>{item.dueOn ? `due ${fmtDay(item.dueOn)}` : 'no due date'}{ctx.withWhom(item).length ? ` · ${ctx.withWhom(item).slice(0, 2).join(', ')}` : ''}</small>
        </span>
      </label>
    </li>
  );
}

function ActivityRow({ ctx, items, editable, tagOptions, onSaved, onSelect }: {
  ctx: Ctx; items: CrmInteraction[]; editable: boolean; tagOptions: Array<{ id: string; label: string }>; onSaved: () => void; onSelect: (key: string) => void;
}) {
  const host = useSurfaceHost();
  const item = items[0];
  const single = items.length === 1;
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<InteractionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const companies = [...new Set(items.flatMap((i) => ctx.companiesOf(i)))];
  const tags = single ? ctx.tagsOf(item) : [];
  const suggested = single ? ctx.suggestedTag(item) : null;
  const us = ctx.ourPerson(item);
  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && single && !detail) {
      const r = await loadInteraction(host, item.id);
      setDetail(r.detail); setError(r.error);
    }
  };
  const tag = async (add: string[], remove: string[]) => {
    setBusy(true); setError(null);
    const r = await tagInteraction(host, item.id, add, remove);
    setBusy(false);
    if (r.error) setError(r.error); else onSaved();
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
            <Derived name="Subject" how={() => (single ? interactionHow(ctx, item) : listHow(ctx, item.subject, `${items.length} threads`, 'Items with the same subject (without Re: or Fw:), kind and day, shown as one row while Collapse duplicate threads is on.', items))}>{item.subject || '(no subject)'}</Derived>
          </button>
          {!single && <small className="x-strong">{items.length} threads</small>}
          {sub && <small>{sub}</small>}
          {!open && item.snippet && <small>{item.snippet}</small>}
          <span className="x-chips">
            {tags.map((t) => (
              <span key={t.id} className="x-tagchip">
                <button type="button" className="x-linkbtn" onClick={() => onSelect(`${t.kind === 'DEAL' ? 'deal' : 'raise'}:${t.id}`)}>{t.name}</button>
                {editable && <button type="button" className="x-x" aria-label={`Take the tag ${t.name} off`} disabled={busy} onClick={() => void tag([], [t.id])}>×</button>}
              </span>
            ))}
            {editable && suggested && <button type="button" className="x-suggest" disabled={busy} onClick={() => void tag([suggested.id], [])} title="Suggested: the company's open deal, else a campaign it is in">+ {suggested.name}</button>}
            {editable && single && item.kind !== 'TASK' && (
              <select className="x-addtag" aria-label="Add a tag" value="" disabled={busy} onChange={(e) => { if (e.target.value) void tag([e.target.value], []); }}>
                <option value="">+ Tag</option>
                {tagOptions.filter((o) => !tags.some((t) => t.id === o.id)).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            )}
          </span>
        </span>
        <span className="x-with">
          {companies.slice(0, 3).map((id, n) => <span key={id}>{n > 0 && ', '}<button type="button" className="x-linkbtn" onClick={() => onSelect(`company:${id}`)}>{ctx.nameOf(id)}</button></span>)}
          {companies.length > 0 && <br />}
          <Who ctx={ctx} items={items} onSelect={onSelect} />
          {us && <span className="x-initials" title={`Our side: ${us.name}`}>{us.initials}</span>}
        </span>
      </div>
      {error && <div className="x-error" role="alert">{error}</div>}
      {open && (
        <div className="x-detail">
          {!single && <ul className="x-list">{items.map((i) => <li key={i.id}>{fmtDay(dayOf(i.occurredAt))} · {ctx.withWhom(i).join(', ') || '—'}</li>)}</ul>}
          {single && !detail && !error && <span role="status"><Spinner />Reading…</span>}
          {detail && (
            <>
              <div className="x-chips">
                {detail.parties.map((p, n) => <span key={n} className="x-tag" title={p.address || undefined}>{PARTY_LABEL[p.role] ?? p.role}: {ctx.partyName(p)}{p.internal ? ' (us)' : ''}</span>)}
              </div>
              {detail.bodyText ? <pre className="x-body">{detail.bodyText}</pre> : <p className="x-note">No notes written.</p>}
              {detail.attachments.length > 0 && <p className="x-note">Files: {detail.attachments.map((a) => a.fileName).join(', ')}</p>}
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

function Who({ ctx, items, onSelect }: { ctx: Ctx; items: CrmInteraction[]; onSelect: (key: string) => void }) {
  const seen = new Set<string>();
  const people = items.flatMap((i) => i.parties).filter((p) => !p.internal && p.entityId && ctx.contact.has(p.entityId))
    .filter((p) => { const k = p.entityId as string; if (seen.has(k)) return false; seen.add(k); return true; });
  const loose = items.flatMap((i) => i.parties).filter((p) => !p.internal && !p.entityId && p.address);
  return (
    <span>
      {people.slice(0, 4).map((p, n) => <span key={p.entityId}>{n > 0 && ', '}<button type="button" className="x-linkbtn x-quiet" onClick={() => onSelect(`contact:${p.entityId}`)}>{ctx.partyName(p)}</button></span>)}
      {people.length > 4 && ` +${people.length - 4}`}
      {!people.length && loose.length > 0 && <span title="Not a contact yet">{ctx.partyName(loose[0])}{loose.length > 1 ? ` +${loose.length - 1}` : ''}</span>}
    </span>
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

/** Log an email, meeting, call, note or task, with the people and companies ticked and a deal or campaign tag. */
function LogForm({ ctx, scope, tagOptions, tagTo, onDone }: { ctx: Ctx; scope: Scope; tagOptions: Array<{ id: string; label: string }>; tagTo: string | null; onDone: () => void }) {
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
  const [tag, setTag] = useState(tagTo ?? (companyId ? ctx.row(companyId).liveDeals[0]?.id ?? '' : ''));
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
    if (!picked.size && !tag) { setError('Tick at least one person or company it was with.'); return; }
    setBusy(true); setError(null);
    const r = await saveInteraction(host, {
      kind, subject: subject.trim(), occurredAt: `${date}T12:00:00Z`, bodyText: body.trim() || null, private: priv,
      direction: kind === 'EMAIL' ? direction : null, location: kind === 'MEETING' ? location.trim() || null : null, dueOn: kind === 'TASK' ? due || null : null,
      parties: [...[...picked].map((id) => ({ entityId: id, role: kind === 'MEETING' && ctx.contact.has(id) ? 'ATTENDEE' : 'TAGGED' })), ...(tag ? [{ entityId: tag, role: 'TAGGED' }] : [])],
    });
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    onDone();
  };

  return (
    <Section title="Log activity">
      <div className="x-formgrid">
        <label>Kind
          <select value={kind} onChange={(e) => setKind(e.target.value)}>{LOG_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
        </label>
        <label className="x-wide">Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="What it was about" /></label>
        <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        {kind === 'TASK' && <label>Due<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>}
        {kind === 'EMAIL' && <label>Direction<select value={direction} onChange={(e) => setDirection(e.target.value)}><option value="OUTBOUND">From us</option><option value="INBOUND">From them</option></select></label>}
        {kind === 'MEETING' && <label>Where<input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Their office, video call…" /></label>}
        <label>Tag
          <select value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">No deal or campaign</option>
            {tagOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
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

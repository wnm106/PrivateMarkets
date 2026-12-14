'use client';

/**
 * New records (/onboarding): New security, New deal, New fund and New investor, one tab each, and
 * Unfinished (docs/ONBOARDING.md). Each flow is filled in on Set up, checked on Check (the records it
 * makes, those it links to on file, the links, what stops it and what can be left to finish later), and
 * written on Create in one pass.
 *
 * A flow can be kept as a draft before anything is made, or created with gaps (required fields, related
 * records or links not given yet). Either is kept as an onboarding run: Unfinished lists them, and the
 * same flow reopens on the run (?run=) to carry on, on the records it made.
 *
 * Every tab is published to the assistant from onboardingTabs, the builder read_surface uses too.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { domainHref } from '@/lib/domain-routes';
import { blankBook, blankFlow, booksFromInput, fromInput, hasAnything, toInput, type BookRow, type FormRecord } from '@/lib/onboarding-form';
import {
  createOnboarding, discardOnboardingDraft, loadOnboardingCatalog, loadOnboardingRun, loadOnboardingRuns, previewOnboarding, saveOnboardingDraft,
  type CreatedRecord, type FlowKey, type OnboardingCatalog, type OnboardingPlan, type OnboardingRun,
} from '@/lib/onboarding';
import { useTemporalStore } from '@/lib/store';
import { usePublishTabs } from '@/lib/view-context';
import { FLOW_KEYS, FLOWS, flowOfSlug } from '@tapestrai/graphql/src/lib/onboarding/flows';
import { COVERAGE_MODES, catalogFlow, planSummary } from '@tapestrai/graphql/src/lib/onboarding/plan';
import { RUN_STATUS_LABELS } from '@tapestrai/graphql/src/lib/onboarding/runs';
import { onboardingTabs, UNFINISHED_TAB } from '@tapestrai/graphql/src/lib/onboarding/tabs';
import { NewRecord, RowsSection, Told } from './RecordForm';

type Step = 'setup' | 'check' | 'created';
const STEPS: Step[] = ['setup', 'check', 'created'];

const today = () => new Date().toISOString().slice(0, 10);
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');

type TabKey = FlowKey | 'UNFINISHED';
const tabOfSlug = (slug: string | null): TabKey | null => (slug === UNFINISHED_TAB ? 'UNFINISHED' : flowOfSlug(slug));
const slugOf = (tab: TabKey) => (tab === 'UNFINISHED' ? UNFINISHED_TAB : FLOWS[tab].slug);

/** The run a flow tab is open on, and the key that remounts its form when another is opened. */
interface OpenRun { key: string; run: OnboardingRun }

export function OnboardingWorkspace() {
  const pathname = usePathname() || '/onboarding';
  const searchParams = useSearchParams();
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const dates = useMemo(() => ({ asOfDate, knowledgeDate }), [asOfDate, knowledgeDate]);
  const [tab, setTabState] = useState<TabKey>(tabOfSlug(searchParams.get('tab')) || 'SECURITY');
  const [catalogs, setCatalogs] = useState<Partial<Record<FlowKey, OnboardingCatalog>>>({});
  const [plans, setPlans] = useState<Partial<Record<FlowKey, OnboardingPlan | null>>>({});
  const [runs, setRuns] = useState<OnboardingRun[] | null>(null);
  const [open, setOpen] = useState<Partial<Record<FlowKey, OpenRun>>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void Promise.all(FLOW_KEYS.map(async (key) => [key, await loadOnboardingCatalog(key)] as const)).then((results) => {
      if (cancelled) return;
      setCatalogs(Object.fromEntries(results.filter(([, result]) => result.catalog).map(([key, result]) => [key, result.catalog])));
      setError(results.map(([, result]) => result.error).find(Boolean) || '');
    });
    return () => { cancelled = true; };
  }, []);

  const reloadRuns = useCallback(async () => {
    const result = await loadOnboardingRuns(dates);
    setRuns(result.runs || []);
    if (result.error) setError(result.error);
  }, [dates]);
  useEffect(() => { void reloadRuns(); }, [reloadRuns]);

  const writeUrl = (next: TabKey, runId: string | null) => {
    const params = new URLSearchParams(window.location.search);
    params.set('tab', slugOf(next));
    if (runId) params.set('run', runId);
    else params.delete('run');
    window.history.replaceState(window.history.state, '', `${pathname}?${params.toString()}`);
  };
  const setTab = (next: TabKey) => {
    setTabState(next);
    writeUrl(next, next === 'UNFINISHED' ? null : open[next]?.run.id || null);
  };

  // Open a run on its flow's tab: read afresh, each record it made with its values on file.
  const openRun = useCallback(async (runId: string) => {
    const result = await loadOnboardingRun(runId, dates);
    if (!result.run) { setError(result.error || 'That onboarding could not be opened.'); return; }
    const run = result.run;
    if (result.catalog) setCatalogs((prev) => ({ ...prev, [run.flow]: result.catalog! }));
    setOpen((prev) => ({ ...prev, [run.flow]: { key: `${run.id}:${Date.now()}`, run } }));
    setTabState(run.flow);
    writeUrl(run.flow, run.id);
    setError('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dates]);
  useEffect(() => {
    const runId = searchParams.get('run');
    if (runId) void openRun(runId);
  // Opened once from the address; later opens come from Unfinished.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [newKeys, setNewKeys] = useState<Partial<Record<FlowKey, number>>>({});
  const formKey = (flow: FlowKey) => open[flow]?.key || `new:${newKeys[flow] || 0}`;
  /** A flow tab saved its run (a draft kept, records made): the address and Unfinished follow, the form stays as it is. */
  const onRunSaved = (flow: FlowKey, run: OnboardingRun | null) => {
    const key = formKey(flow);
    setOpen((prev) => ({ ...prev, [flow]: run ? { key, run } : undefined }));
    if (!run) setNewKeys((prev) => ({ ...prev, [flow]: Number(key.split(':')[1]) || 0 }));
    writeUrl(flow, run && (run.status === 'DRAFT' || run.status === 'OPEN') ? run.id : null);
    void reloadRuns();
  };
  /** Leave the run a flow tab is on and start a blank one. */
  const startNew = (flow: FlowKey) => {
    setOpen((prev) => ({ ...prev, [flow]: undefined }));
    setNewKeys((prev) => ({ ...prev, [flow]: Date.now() }));
    writeUrl(flow, null);
  };

  // Every tab, open or not: its records and fields from the catalog, its last Check, and Unfinished.
  const tabs = useMemo(() => onboardingTabs(
    Object.fromEntries(FLOW_KEYS.map((key) => [key, catalogs[key] ? { catalog: catalogs[key]!, plan: plans[key] || null } : null])),
    { runs, today: today() },
  ), [catalogs, plans, runs]);
  usePublishTabs(tabs);

  const unfinishedCount = (runs || []).length;
  return (
    <div className="view-fade onb-page">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }} />
          <div>
            <div className="page-title">New records</div>
            <div className="page-meta">Set up a security, a deal, a fund or an investor with the records it links to, picked from those on file or set up new. Required fields come first; the rest of each template is under More fields. Save a draft, or create with gaps and finish later from Unfinished.</div>
          </div>
        </div>
      </div>
      {error && <div role="alert" className="resp-note resp-error">{error}</div>}
      <div className="da-tabs" role="tablist" aria-label="Kind of record">
        {FLOW_KEYS.map((key) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{FLOWS[key].label}</button>
        ))}
        <button type="button" role="tab" aria-selected={tab === 'UNFINISHED'} className={tab === 'UNFINISHED' ? 'on' : ''} onClick={() => setTab('UNFINISHED')}>
          Unfinished{unfinishedCount > 0 && <span className="onb-count"> {unfinishedCount}</span>}
        </button>
      </div>
      {FLOW_KEYS.map((key) => (
        <div key={key} role="tabpanel" aria-label={FLOWS[key].label} hidden={tab !== key}>
          <FlowPanel
            key={formKey(key)}
            flow={key}
            catalog={catalogs[key] || null}
            run={open[key]?.run || null}
            dates={dates}
            onPlan={(plan) => setPlans((prev) => ({ ...prev, [key]: plan }))}
            onRunSaved={(run) => onRunSaved(key, run)}
            onOpenRun={(id) => void openRun(id)}
            onStartNew={() => startNew(key)}
          />
        </div>
      ))}
      <div role="tabpanel" aria-label="Unfinished" hidden={tab !== 'UNFINISHED'}>
        <UnfinishedPanel runs={runs} onOpen={(id) => void openRun(id)} />
      </div>
    </div>
  );
}

function Stepper({ step, reachable, onStep, labels }: { step: Step; reachable: Record<Step, boolean>; onStep: (step: Step) => void; labels: Record<Step, string> }) {
  const at = STEPS.indexOf(step);
  return (
    <ol className="acct-steps onb-steps" aria-label="Steps">
      {STEPS.map((key, index) => (
        <li key={key} className={`${index <= at ? 'is-reached' : ''}${index === at ? ' is-current' : ''}`}>
          <button type="button" disabled={!reachable[key]} aria-current={index === at ? 'step' : undefined} onClick={() => onStep(key)}>
            <span className="acct-step-dot" aria-hidden="true" data-mark={index < at ? '✓' : String(index + 1)} />
            {labels[key]}
          </button>
        </li>
      ))}
    </ol>
  );
}

function FlowPanel({ flow, catalog, run, dates, onPlan, onRunSaved, onOpenRun, onStartNew }: {
  flow: FlowKey;
  catalog: OnboardingCatalog | null;
  /** The run this tab is open on: a draft, or records made with gaps. */
  run: OnboardingRun | null;
  dates: { asOfDate: string | null; knowledgeDate: string | null };
  onPlan: (plan: OnboardingPlan | null) => void;
  onRunSaved: (run: OnboardingRun | null) => void;
  onOpenRun: (id: string) => void;
  onStartNew: () => void;
}) {
  // The shared flow with the client's own steps (a Harbor Lite fund's allocation targets).
  const definition = useMemo(() => catalogFlow(flow, catalog), [flow, catalog]);
  const root = definition.root;
  const [record, setRecord] = useState<FormRecord>(() => (run ? fromInput(root, run.input.root) : blankFlow(root)));
  const [valuesFrom, setValuesFrom] = useState(run?.input.valuesFrom || today());
  const [books, setBooks] = useState<BookRow[]>(() => booksFromInput(run?.input));
  const [step, setStep] = useState<Step>('setup');
  const [plan, setPlan] = useState<OnboardingPlan | null>(null);
  const [created, setCreated] = useState<CreatedRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  // Opened on records made earlier: the steps read Fill in, Check, Saved. A run made here stays Set up, Check, Created.
  const [finishing] = useState(run?.status === 'OPEN');

  const input = () => ({ root: toInput(record), valuesFrom, books: definition.books && !record.id ? books.map(({ basis, mode, startsOn }) => ({ basis, mode, startsOn })) : [] });
  const check = async () => {
    setBusy(true);
    setMessage('');
    const result = await previewOnboarding(flow, input(), dates);
    setBusy(false);
    if (result.error || !result.plan) { setMessage(result.error || 'The check did not run.'); return; }
    setPlan(result.plan);
    onPlan(result.plan);
    setStep('check');
  };
  const create = async () => {
    setBusy(true);
    setMessage('');
    const result = await createOnboarding(flow, input(), { ...dates, runId: run?.id || null, allowGaps: Boolean(plan?.gaps.length) });
    setBusy(false);
    if (result.error) { setMessage(result.error); return; }
    setCreated(result.created);
    if (result.plan) setPlan(result.plan);
    setNote(result.note);
    onRunSaved(result.run);
    setStep('created');
  };
  const saveDraft = async () => {
    setBusy(true);
    setMessage('');
    const result = await saveOnboardingDraft(flow, input(), run?.id || null);
    setBusy(false);
    if (result.error || !result.run) { setMessage(result.error || 'The draft was not saved.'); return; }
    onRunSaved(result.run);
    setMessage(`Draft saved at ${new Date(result.run.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Open it again from Unfinished.`);
  };
  const discard = async () => {
    if (!run) return;
    setBusy(true);
    const result = await discardOnboardingDraft(run.id);
    setBusy(false);
    if (result.error) { setMessage(result.error); return; }
    onRunSaved(null);
    onStartNew();
  };
  // A new tranche security is issued by the deal's company.
  const company = record.children.issuer?.[0];
  const inherited = flow === 'DEAL' ? { security: `Issued by the deal's company${company?.mode === 'NEW' && company.name ? `, ${company.name}` : ''}.` } : undefined;
  const rows = (root.children || []).filter((child) => child.many);
  const labels: Record<Step, string> = finishing ? { setup: 'Fill in', check: 'Check', created: 'Saved' } : { setup: 'Set up', check: 'Check', created: 'Created' };
  const canDraft = !finishing && (!run || run.status === 'DRAFT');

  return (
    <div className="acct-tab">
      <Stepper step={step} labels={labels} reachable={{ setup: step !== 'created', check: Boolean(plan) && step !== 'created', created: step === 'created' }} onStep={setStep} />
      <div className={`acct-wf-grid${step === 'created' ? ' is-wide' : ''}`}>
        <div className="acct-wf-main">
          <form className="onb-form" hidden={step !== 'setup'} onSubmit={(event) => { event.preventDefault(); void check(); }}>
            <section className="acct-section">
              <h4>{finishing ? `Finish ${definition.label.toLowerCase()}` : definition.label}<span className="acct-aside">
                <label className="onb-inline">Values hold from <input className="text-input" type="date" value={valuesFrom} aria-label="Values hold from" onChange={(event) => setValuesFrom(event.target.value)} /></label>
              </span></h4>
              <p className="onb-help">{finishing ? 'The records this onboarding made show their values on file at your As Of and Known dates. Fill in what is still missing, marked *, and Check.' : root.help}</p>
              <NewRecord node={root} catalog={catalog} record={record} onChange={setRecord} valuesFrom={valuesFrom} inherited={inherited} />
            </section>
            {rows.map((child) => (
              <RowsSection key={child.key} node={child} catalog={catalog} rows={record.children[child.key] || []} onChange={(next) => setRecord({ ...record, children: { ...record.children, [child.key]: next } })} valuesFrom={valuesFrom} inherited={inherited} />
            ))}
            {definition.books && !record.id && <BooksSection catalog={catalog} rows={books} onChange={setBooks} startsOn={valuesFrom} />}
            <div className="acct-actions">
              <button type="submit" className="btn btn-primary" disabled={busy || !catalog}>{busy ? 'Working…' : 'Check'}</button>
              {canDraft && <button type="button" className="btn" disabled={busy || !hasAnything(record)} onClick={() => void saveDraft()}>Save draft</button>}
              {run?.status === 'DRAFT' && <button type="button" className="btn" disabled={busy} onClick={() => void discard()}>Discard draft</button>}
              {message && <span className="resp-note" role="status">{message}</span>}
            </div>
          </form>
          {step === 'check' && plan && <CheckMain plan={plan} />}
          {step === 'created' && plan && <CreatedMain plan={plan} created={created} run={run} note={note} onAgain={onStartNew} onFinish={(id) => onOpenRun(id)} />}
        </div>
        {step !== 'created' && (
          <aside className="acct-wf-rail">
            <Rail plan={step === 'check' ? plan : null} run={run} finishing={finishing} busy={busy} message={step === 'check' ? message : ''} onBack={() => setStep('setup')} onCreate={() => void create()} onStartNew={onStartNew} flowLabel={definition.label} />
          </aside>
        )}
      </div>
    </div>
  );
}

function BooksSection({ catalog, rows, onChange, startsOn }: { catalog: OnboardingCatalog | null; rows: BookRow[]; onChange: (rows: BookRow[]) => void; startsOn: string }) {
  const set = (key: string, patch: Partial<BookRow>) => onChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  return (
    <section className="acct-section">
      <h4>Books<span className="acct-aside"><Told name="Books" value={rows.length} formula="The bases the accounting engine keeps for the new fund, each from its first day. The same as Set up a book in Accounting." /></span></h4>
      <p className="onb-help">The books the accounting engine keeps for the fund. Shadow runs beside the administrator; Book of record is the official book. Policies come from the client&apos;s Accounting setup.</p>
      {rows.length === 0 && <p className="resp-note">No books yet. The fund can be set up in Accounting later, or choose Add a basis.</p>}
      {rows.length > 0 && (
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Basis</th><th>Coverage</th><th>Books start</th><th></th></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.key}>
                  <td><select className="text-input" aria-label={`Books ${index + 1} basis`} value={row.basis} onChange={(event) => set(row.key, { basis: event.target.value })}>
                    {(catalog?.bases || []).map((basis) => <option key={basis.code} value={basis.code}>{basis.label}{basis.engineReady ? '' : ' (reported only for now)'}</option>)}
                  </select></td>
                  <td><select className="text-input" aria-label={`Books ${index + 1} coverage`} value={row.mode} onChange={(event) => set(row.key, { mode: event.target.value })}>
                    {COVERAGE_MODES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                  </select></td>
                  <td><input className="text-input" type="date" aria-label={`Books ${index + 1} start`} value={row.startsOn} onChange={(event) => set(row.key, { startsOn: event.target.value })} /></td>
                  <td><button type="button" className="btn btn-sm" onClick={() => onChange(rows.filter((item) => item.key !== row.key))}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="acct-actions"><button type="button" className="btn btn-sm" onClick={() => onChange([...rows, { ...blankBook(startsOn), basis: rows.some((row) => row.basis === 'GAAP') ? 'CASH' : 'GAAP' }])}>Add a basis</button></div>
    </section>
  );
}

const CHECK_FORMULA = 'Worked out at Check from what was filled in, the catalog (each template\'s required fields, each type\'s required links), the codes on file and, for records this onboarding made, their values and links on file at your As Of and Known dates.';

function RunBox({ run, onStartNew }: { run: OnboardingRun; onStartNew: () => void }) {
  return (
    <section className="acct-rail-box">
      <h4>This onboarding</h4>
      <dl className="onb-facts">
        <dt>Status</dt><dd><Told name="Status" value={RUN_STATUS_LABELS[run.status]} formula="Draft: saved, nothing made yet. Created, to finish: its records are on file and something required is still to give. Done: nothing left." /></dd>
        <dt>Started by</dt><dd><Told name="Started by" value={run.createdByName || 'Someone in the client'} formula="Who first saved or created it. Anyone in the client can continue it." /></dd>
        <dt>Started</dt><dd><Told name="Started" value={day(run.createdAt)} formula="When it was first saved or created." /></dd>
        <dt>Last saved</dt><dd><Told name="Last saved" value={day(run.updatedAt)} formula="When it was last saved." /></dd>
        {run.status === 'OPEN' && <><dt>To finish</dt><dd><Told name="To finish" value={run.toFinish} formula="Each required field still empty, and each required related record or link not given, on the records it made, read at your As Of and Known dates." /></dd></>}
      </dl>
      <button type="button" className="btn" onClick={onStartNew}>Start a new one instead</button>
    </section>
  );
}

function Rail({ plan, run, finishing, busy, message, onBack, onCreate, onStartNew, flowLabel }: {
  plan: OnboardingPlan | null; run: OnboardingRun | null; finishing: boolean; busy: boolean; message: string; onBack: () => void; onCreate: () => void; onStartNew: () => void; flowLabel: string;
}) {
  if (!plan) {
    return (
      <>
        <section className="acct-rail-box is-primary">
          <h4>{finishing ? 'What this will save' : 'What this will make'}</h4>
          <p className="resp-note">{finishing ? 'Worked out at Check: the values filled in on each record made, and anything new. Nothing is written until Save.' : 'Worked out at Check: each new record, each one linked on file, and the links between them. Nothing is written until Create.'}</p>
        </section>
        {run && <RunBox run={run} onStartNew={onStartNew} />}
        {!run && (
          <section className="acct-rail-box">
            <h4>How it works</h4>
            <ul className="onb-rail-list">
              <li>Fields marked * are required by the record&apos;s template or by this flow.</li>
              <li>Missing something? Save draft keeps what you have, or Check and create with gaps: the records are made and listed under Unfinished to finish later.</li>
              <li>A related record is one On file, or a New one with its own required fields.</li>
            </ul>
          </section>
        )}
      </>
    );
  }
  const summary = planSummary(plan);
  const verb = finishing ? 'Save' : `Create ${flowLabel.toLowerCase()}`;
  const label = busy ? (finishing ? 'Saving…' : 'Creating…')
    : !summary.ready || summary.complete ? (finishing ? 'Save and finish' : verb)
      : finishing ? `Save, ${summary.toFinish} left to finish` : `Create with ${summary.toFinish} to finish`;
  return (
    <>
      <section className="acct-rail-box is-primary">
        <h4>{finishing ? 'What this will save' : 'What this will make'}</h4>
        <dl className="onb-facts">
          <dt>New records</dt><dd><Told name="New records" value={summary.newRecords} formula={`${CHECK_FORMULA} ${summary.newByType.map((row) => `${row.count} ${row.type}`).join(', ') || 'None'}.`} /></dd>
          {summary.finishing > 0 && <><dt>Filled in</dt><dd><Told name="Filled in" value={summary.finishing} formula="Records this onboarding made earlier, filled in here." /></dd></>}
          <dt>Linked on file</dt><dd><Told name="Linked on file" value={summary.linkedOnFile} formula="Records picked from those on file: linked to, not changed." /></dd>
          <dt>Links</dt><dd><Told name="Links" value={summary.links} formula="Relationships written between the records, each where at least one end is new or made by this onboarding. One already on file is not written again." /></dd>
          <dt>Values</dt><dd><Told name="Values" value={summary.values} formula={`Fields filled in on new records, and changed on records made earlier, written from the Manual source holding from ${plan.valuesFrom}.`} /></dd>
          {summary.books > 0 && <><dt>Books</dt><dd><Told name="Books" value={summary.books} formula="Bases the accounting engine will keep for the new fund." /></dd></>}
          <dt>To finish later</dt><dd><Told name="To finish later" value={summary.toFinish} formula="Each required field left empty, and each required related record or link not given. They do not stop the write; the onboarding stays under Unfinished until they are given." /></dd>
        </dl>
        <button type="button" className={`btn ${summary.complete ? 'btn-primary' : 'btn-warn'}`} disabled={busy || !summary.ready} onClick={onCreate}>{label}</button>
        <button type="button" className="btn" onClick={onBack}>Back to {finishing ? 'fill in' : 'set up'}</button>
        {message && <p className="resp-note resp-error" role="alert">{message}</p>}
      </section>
      <section className="acct-rail-box">
        <h4>Checks</h4>
        <ul className="acct-checks">
          {plan.blocking.map((text) => <li key={text} className="is-stop"><span className="acct-check-mark" aria-label="Stops the write">×</span><Told name="Stops the write" value={text} formula={CHECK_FORMULA} /></li>)}
          {plan.gaps.map((gap) => <li key={gap.text} className="is-warn"><span className="acct-check-mark" aria-label="To finish later">!</span><Told name="To finish later" value={gap.text} formula={`${CHECK_FORMULA} It does not stop the write: it is kept to finish later.`} /></li>)}
          {plan.warnings.map((text) => <li key={text} className="is-warn"><span className="acct-check-mark" aria-label="Note">!</span><Told name="Note" value={text} formula={CHECK_FORMULA} /></li>)}
          {summary.complete && <li className="is-ok"><span className="acct-check-mark" aria-label="Passes">✓</span><Told name="Ready" value="Every required field and link is given, and every code is free." formula={CHECK_FORMULA} /></li>}
        </ul>
      </section>
      {run && <RunBox run={run} onStartNew={onStartNew} />}
    </>
  );
}

const statusOf = (row: OnboardingPlan['records'][number]) => (row.isNew ? 'New' : row.edited ? 'Made earlier' : 'On file');

function CheckMain({ plan }: { plan: OnboardingPlan }) {
  return (
    <>
      <section className="acct-section">
        <h4>Records</h4>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Record</th><th>Name</th><th>Status</th><th>Code</th><th>Values</th><th>Still to give</th></tr></thead>
            <tbody>
              {plan.records.map((row) => (
                <tr key={row.ref}>
                  <td>{row.label}</td>
                  <td><Told name={`${row.label} name`} value={row.name || 'Not given'} formula={row.isNew ? 'As typed, or named from the records around it.' : 'As on file.'} /></td>
                  <td><span className="acct-pill">{statusOf(row)}</span></td>
                  <td className="acct-nowrap"><Told name={`${row.label} code`} value={row.code} formula={row.isNew ? 'As typed, or made from the type and name, numbered past any code on file.' : 'The record on file.'} /></td>
                  <td><Told name={`${row.label} values`} value={row.isNew || row.edited ? (row.fields.map((field) => `${field.name}: ${field.value}`).join('; ') || (row.edited ? 'No change' : 'None')) : 'Not changed'} formula={row.isNew ? `Written from the Manual source, holding from ${plan.valuesFrom}.` : row.edited ? `Only values that differ from those on file are written, from the Manual source, holding from ${plan.valuesFrom}.` : 'A record on file is linked to, not changed.'} /></td>
                  <td><Told name={`${row.label} still to give`} value={row.missing.length ? row.missing.join(', ') : 'Nothing'} formula="Required fields with no value here or on file. They are kept to finish later." /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="acct-section">
        <h4>Links</h4>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>From</th><th>To</th><th>Relationship</th></tr></thead>
            <tbody>
              {plan.links.length === 0 && <tr><td colSpan={3} className="resp-note">No links.</td></tr>}
              {plan.links.map((link) => (
                <tr key={`${link.code}|${link.parentRef}|${link.childRef}`}>
                  <td><Told name="From" value={link.parentName} formula="The record the link is stored on (its parent end)." /></td>
                  <td><Told name="To" value={link.childName} formula="The record it points to (its child end)." /></td>
                  <td><Told name="Relationship" value={link.name} formula={`The relationship type ${link.code}, written from ${plan.valuesFrom} unless it is already on file.`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {plan.books.length > 0 && (
        <section className="acct-section">
          <h4>Books</h4>
          <ul className="onb-rail-list">
            {plan.books.map((book) => <li key={book.basis}><Told name={`${book.basisLabel} books`} value={`${book.basisLabel}, ${book.modeLabel}, from ${book.startsOn}`} formula="Set as the fund's coverage, as Set up a book in Accounting does. Run the books after." /></li>)}
          </ul>
        </section>
      )}
    </>
  );
}

function CreatedMain({ plan, created, run, note, onAgain, onFinish }: { plan: OnboardingPlan; created: CreatedRecord[]; run: OnboardingRun | null; note: string; onAgain: () => void; onFinish: (runId: string) => void }) {
  const label = new Map(plan.records.map((row) => [row.ref, row.label]));
  const made = new Set(created.map((row) => row.id));
  // Every record the onboarding holds: made now, or made earlier and filled in now.
  const rows = run?.records.length ? run.records : created.map((row) => ({ ...row, label: label.get(row.ref) || row.domain }));
  const left = run?.status === 'OPEN';
  return (
    <section className="acct-section">
      <h4>{left ? 'Created, to finish' : 'Created'}<span className="acct-aside"><Told name="Records" value={rows.length} formula="The records this onboarding holds: made now, or made earlier and filled in now." /></span></h4>
      <p className="onb-help">
        {plan.title.replace(/^Finish /, 'New ')}.{' '}
        {left
          ? `${run!.toFinish} ${run!.toFinish === 1 ? 'thing is' : 'things are'} left to finish. It is under Unfinished, and Finish onboarding on each record's page opens it again.`
          : 'Nothing is left to finish. Open a record to add more of its fields, or start another.'}
      </p>
      {note && <p className="resp-note resp-error" role="alert">{note}</p>}
      {left && (
        <dl className="onb-facts onb-made">
          <dt>To finish</dt><dd><Told name="To finish" value={run!.toFinish} formula="Each required field still empty, and each required related record or link not given, on the records this onboarding holds." /></dd>
        </dl>
      )}
      {left && run!.gaps.length > 0 && (
        <ul className="acct-checks">
          {run!.gaps.map((gap) => <li key={gap.text} className="is-warn"><span className="acct-check-mark" aria-label="To finish later">!</span><Told name="To finish later" value={gap.text} formula={CHECK_FORMULA} /></li>)}
        </ul>
      )}
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Record</th><th>Name</th><th>Code</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td>{row.label}</td>
                <td><a href={`${domainHref(row.domain)}/${row.id}`}><Told name="Record" value={row.name} formula="The record as on file. Open it to see and edit every field." /></a></td>
                <td className="acct-nowrap"><Told name="Code" value={row.code} formula="The code it was created with." /></td>
                <td><span className="acct-pill">{made.has(row.id) ? 'Made now' : 'Made earlier'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="acct-actions">
        {left && <button type="button" className="btn btn-primary" onClick={() => onFinish(run!.id)}>Finish now</button>}
        <button type="button" className={left ? 'btn' : 'btn btn-primary'} onClick={onAgain}>Set up another</button>
      </div>
    </section>
  );
}

/** Unfinished: drafts, and records created with gaps, each opening its flow on the run. */
function UnfinishedPanel({ runs, onOpen }: { runs: OnboardingRun[] | null; onOpen: (id: string) => void }) {
  if (!runs) return <p className="resp-note">Loading unfinished onboardings…</p>;
  const open = runs.filter((run) => run.status === 'OPEN');
  const drafts = runs.filter((run) => run.status === 'DRAFT');
  const age = (iso: string) => Math.max(0, Math.round((Date.parse(`${today()}T00:00:00Z`) - Date.parse(`${day(iso)}T00:00:00Z`)) / 86_400_000));
  const opener = (run: OnboardingRun) => (
    <button type="button" className="onb-link" onClick={() => onOpen(run.id)}>
      <Told name="Onboarding" value={run.title} formula={`${FLOWS[run.flow].label} flow. Opens it on its tab to carry on.`} />
    </button>
  );
  return (
    <div className="acct-tab">
      <section className="acct-section">
        <h4>Created, to finish<span className="acct-aside"><Told name="Created, to finish" value={open.length} formula="Onboardings whose records are on file with something required still to give. Worked out again from the records at your As Of and Known dates." /></span></h4>
        <p className="onb-help">Records made with gaps. Open one to fill in what is left on the records it made; a field filled in on the record&apos;s own page counts too.</p>
        {open.length === 0 ? <p className="resp-note">Nothing is waiting to be finished.</p> : (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Onboarding</th><th>Started by</th><th>Started</th><th>Age</th><th>To finish</th><th>What is left</th></tr></thead>
              <tbody>
                {open.map((run) => (
                  <tr key={run.id}>
                    <td>{opener(run)}</td>
                    <td><Told name="Started by" value={run.createdByName || 'Someone in the client'} formula="Who created it. Anyone in the client can finish it." /></td>
                    <td className="acct-nowrap"><Told name="Started" value={day(run.createdAt)} formula="When its records were first created." /></td>
                    <td className="acct-nowrap"><Told name="Age" value={`${age(run.createdAt)} d`} formula="Days since it was started." /></td>
                    <td className="acct-nowrap"><Told name="To finish" value={run.toFinish} formula="Each required field still empty, and each required related record or link not given." /></td>
                    <td><Told name="What is left" value={run.gaps.slice(0, 2).map((gap) => gap.text).join(' ') + (run.gaps.length > 2 ? ` And ${run.gaps.length - 2} more.` : '')} formula="The first things left, by record. Open it for the full list." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="acct-section">
        <h4>Drafts<span className="acct-aside"><Told name="Drafts" value={drafts.length} formula="Onboardings saved before anything was created." /></span></h4>
        <p className="onb-help">Saved before anything was created. Open one to carry on, then Check and Create, or discard it.</p>
        {drafts.length === 0 ? <p className="resp-note">No drafts.</p> : (
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Onboarding</th><th>Started by</th><th>Started</th><th>Last saved</th></tr></thead>
              <tbody>
                {drafts.map((run) => (
                  <tr key={run.id}>
                    <td>{opener(run)}</td>
                    <td><Told name="Started by" value={run.createdByName || 'Someone in the client'} formula="Who first saved it. Anyone in the client can carry it on." /></td>
                    <td className="acct-nowrap"><Told name="Started" value={day(run.createdAt)} formula="When it was first saved." /></td>
                    <td className="acct-nowrap"><Told name="Last saved" value={day(run.updatedAt)} formula="When it was last saved." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

'use client';

/**
 * New records (/onboarding): New security, New deal, New fund and New investor, one tab each
 * (docs/ONBOARDING.md). Each flow is filled in on Set up, checked on Check (the records it makes, those
 * it links to on file, the links and what is missing), and written on Create in one pass.
 *
 * Every tab is published to the assistant from onboardingTabs, the builder read_surface uses too.
 */
import { useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { domainHref } from '@/lib/domain-routes';
import { blankBook, blankFlow, toInput, type BookRow, type FormRecord } from '@/lib/onboarding-form';
import { createOnboarding, loadOnboardingCatalog, previewOnboarding, type CreatedRecord, type FlowKey, type OnboardingCatalog, type OnboardingPlan } from '@/lib/onboarding';
import { usePublishTabs } from '@/lib/view-context';
import { FLOW_KEYS, FLOWS, flowOfSlug } from '@tapestrai/graphql/src/lib/onboarding/flows';
import { COVERAGE_MODES, catalogFlow, planSummary } from '@tapestrai/graphql/src/lib/onboarding/plan';
import { onboardingTabs } from '@tapestrai/graphql/src/lib/onboarding/tabs';
import { NewRecord, RowsSection, Told } from './RecordForm';

type Step = 'setup' | 'check' | 'created';
const STEPS: Step[] = ['setup', 'check', 'created'];
const STEP_LABELS: Record<Step, string> = { setup: 'Set up', check: 'Check', created: 'Created' };

const today = () => new Date().toISOString().slice(0, 10);

export function OnboardingWorkspace() {
  const pathname = usePathname() || '/onboarding';
  const searchParams = useSearchParams();
  const [flow, setFlowState] = useState<FlowKey>(flowOfSlug(searchParams.get('tab')) || 'SECURITY');
  const [catalogs, setCatalogs] = useState<Partial<Record<FlowKey, OnboardingCatalog>>>({});
  const [plans, setPlans] = useState<Partial<Record<FlowKey, OnboardingPlan | null>>>({});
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

  const setFlow = (key: FlowKey) => {
    setFlowState(key);
    const params = new URLSearchParams(window.location.search);
    params.set('tab', FLOWS[key].slug);
    window.history.replaceState(window.history.state, '', `${pathname}?${params.toString()}`);
  };

  // Every tab, open or not: its records and fields from the catalog, and its last Check.
  const tabs = useMemo(() => onboardingTabs(Object.fromEntries(FLOW_KEYS.map((key) => [key, catalogs[key] ? { catalog: catalogs[key]!, plan: plans[key] || null } : null]))), [catalogs, plans]);
  usePublishTabs(tabs);

  return (
    <div className="view-fade onb-page">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: 'var(--accent)' }} />
          <div>
            <div className="page-title">New records</div>
            <div className="page-meta">Set up a security, a deal, a fund or an investor with the records it links to, picked from those on file or set up new. Required fields come first; the rest of each template is under More fields.</div>
          </div>
        </div>
      </div>
      {error && <div role="alert" className="resp-note resp-error">{error}</div>}
      <div className="da-tabs" role="tablist" aria-label="Kind of record">
        {FLOW_KEYS.map((key) => (
          <button key={key} type="button" role="tab" aria-selected={flow === key} className={flow === key ? 'on' : ''} onClick={() => setFlow(key)}>{FLOWS[key].label}</button>
        ))}
      </div>
      {FLOW_KEYS.map((key) => (
        <div key={key} role="tabpanel" aria-label={FLOWS[key].label} hidden={flow !== key}>
          <FlowPanel flow={key} catalog={catalogs[key] || null} onPlan={(plan) => setPlans((prev) => ({ ...prev, [key]: plan }))} />
        </div>
      ))}
    </div>
  );
}

function Stepper({ step, reachable, onStep }: { step: Step; reachable: Record<Step, boolean>; onStep: (step: Step) => void }) {
  const at = STEPS.indexOf(step);
  return (
    <ol className="acct-steps onb-steps" aria-label="Steps">
      {STEPS.map((key, index) => (
        <li key={key} className={`${index <= at ? 'is-reached' : ''}${index === at ? ' is-current' : ''}`}>
          <button type="button" disabled={!reachable[key]} aria-current={index === at ? 'step' : undefined} onClick={() => onStep(key)}>
            <span className="acct-step-dot" aria-hidden="true" data-mark={index < at ? '✓' : String(index + 1)} />
            {STEP_LABELS[key]}
          </button>
        </li>
      ))}
    </ol>
  );
}

function FlowPanel({ flow, catalog, onPlan }: { flow: FlowKey; catalog: OnboardingCatalog | null; onPlan: (plan: OnboardingPlan | null) => void }) {
  // The shared flow with the client's own steps (a Harbor Lite fund's allocation targets).
  const definition = useMemo(() => catalogFlow(flow, catalog), [flow, catalog]);
  const root = definition.root;
  const [record, setRecord] = useState<FormRecord>(() => blankFlow(root));
  const [valuesFrom, setValuesFrom] = useState(today());
  const [books, setBooks] = useState<BookRow[]>([]);
  const [step, setStep] = useState<Step>('setup');
  const [plan, setPlan] = useState<OnboardingPlan | null>(null);
  const [created, setCreated] = useState<CreatedRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const input = () => ({ root: toInput(record), valuesFrom, books: definition.books ? books.map(({ basis, mode, startsOn }) => ({ basis, mode, startsOn })) : [] });
  const check = async () => {
    setBusy(true);
    setMessage('');
    const result = await previewOnboarding(flow, input());
    setBusy(false);
    if (result.error || !result.plan) { setMessage(result.error || 'The check did not run.'); return; }
    setPlan(result.plan);
    onPlan(result.plan);
    setStep('check');
  };
  const create = async () => {
    setBusy(true);
    setMessage('');
    const result = await createOnboarding(flow, input());
    setBusy(false);
    if (result.error) { setMessage(result.error); return; }
    setCreated(result.created);
    if (result.plan) setPlan(result.plan);
    setStep('created');
  };
  const startAgain = () => {
    setRecord(blankFlow(root));
    setBooks([]);
    setPlan(null);
    onPlan(null);
    setCreated([]);
    setMessage('');
    setStep('setup');
  };
  // A new tranche security is issued by the deal's company.
  const company = record.children.issuer?.[0];
  const inherited = flow === 'DEAL' ? { security: `Issued by the deal's company${company?.mode === 'NEW' && company.name ? `, ${company.name}` : ''}.` } : undefined;
  const rows = (root.children || []).filter((child) => child.many);

  return (
    <div className="acct-tab">
      <Stepper step={step} reachable={{ setup: step !== 'created', check: Boolean(plan) && step !== 'created', created: step === 'created' }} onStep={setStep} />
      <div className={`acct-wf-grid${step === 'created' ? ' is-wide' : ''}`}>
        <div className="acct-wf-main">
          <form className="onb-form" hidden={step !== 'setup'} onSubmit={(event) => { event.preventDefault(); void check(); }}>
            <section className="acct-section">
              <h4>{definition.label}<span className="acct-aside">
                <label className="onb-inline">Values hold from <input className="text-input" type="date" value={valuesFrom} aria-label="Values hold from" onChange={(event) => setValuesFrom(event.target.value)} /></label>
              </span></h4>
              <p className="onb-help">{root.help}</p>
              <NewRecord node={root} catalog={catalog} record={record} onChange={setRecord} valuesFrom={valuesFrom} inherited={inherited} />
            </section>
            {rows.map((child) => (
              <RowsSection key={child.key} node={child} catalog={catalog} rows={record.children[child.key] || []} onChange={(next) => setRecord({ ...record, children: { ...record.children, [child.key]: next } })} valuesFrom={valuesFrom} inherited={inherited} />
            ))}
            {definition.books && <BooksSection catalog={catalog} rows={books} onChange={setBooks} startsOn={valuesFrom} />}
            <div className="acct-actions">
              <button type="submit" className="btn btn-primary" disabled={busy || !catalog}>{busy ? 'Checking…' : 'Check'}</button>
              {message && <span className="resp-note" role="status">{message}</span>}
            </div>
          </form>
          {step === 'check' && plan && <CheckMain plan={plan} />}
          {step === 'created' && plan && <CreatedMain plan={plan} created={created} onAgain={startAgain} />}
        </div>
        {step !== 'created' && (
          <aside className="acct-wf-rail">
            <Rail plan={step === 'check' ? plan : null} busy={busy} message={step === 'check' ? message : ''} onBack={() => setStep('setup')} onCreate={() => void create()} flowLabel={definition.label} />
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

const CHECK_FORMULA = 'Worked out at Check from what was filled in, the catalog (each template\'s required fields, each type\'s required links) and the codes on file.';

function Rail({ plan, busy, message, onBack, onCreate, flowLabel }: { plan: OnboardingPlan | null; busy: boolean; message: string; onBack: () => void; onCreate: () => void; flowLabel: string }) {
  if (!plan) {
    return (
      <>
        <section className="acct-rail-box is-primary">
          <h4>What this will make</h4>
          <p className="resp-note">Worked out at Check: each new record, each one linked on file, and the links between them. Nothing is written until Create.</p>
        </section>
        <section className="acct-rail-box">
          <h4>How it works</h4>
          <ul className="onb-rail-list">
            <li>Fields marked * are required by the record&apos;s template or by this flow.</li>
            <li>More fields holds the rest of each template. Fill what you know now; the rest can be added on the record later.</li>
            <li>A related record is one On file, or a New one with its own required fields.</li>
          </ul>
        </section>
      </>
    );
  }
  const summary = planSummary(plan);
  return (
    <>
      <section className="acct-rail-box is-primary">
        <h4>What this will make</h4>
        <dl className="onb-facts">
          <dt>New records</dt><dd><Told name="New records" value={summary.newRecords} formula={`${CHECK_FORMULA} ${summary.newByType.map((row) => `${row.count} ${row.type}`).join(', ')}.`} /></dd>
          <dt>Linked on file</dt><dd><Told name="Linked on file" value={summary.linkedOnFile} formula="Records picked from those on file: linked to, not changed." /></dd>
          <dt>Links</dt><dd><Told name="Links" value={summary.links} formula="Relationships written between the records, each where at least one end is new." /></dd>
          <dt>Values</dt><dd><Told name="Values" value={summary.values} formula={`Fields filled in on the new records, written from the Manual source holding from ${plan.valuesFrom}.`} /></dd>
          {summary.books > 0 && <><dt>Books</dt><dd><Told name="Books" value={summary.books} formula="Bases the accounting engine will keep for the new fund." /></dd></>}
        </dl>
        <button type="button" className="btn btn-primary" disabled={busy || !summary.ready} onClick={onCreate}>{busy ? 'Creating…' : `Create ${flowLabel.toLowerCase()}`}</button>
        <button type="button" className="btn" onClick={onBack}>Back to set up</button>
        {message && <p className="resp-note resp-error" role="alert">{message}</p>}
      </section>
      <section className="acct-rail-box">
        <h4>Checks</h4>
        <ul className="acct-checks">
          {plan.blocking.map((text) => <li key={text} className="is-stop"><span className="acct-check-mark" aria-label="Stops creating">×</span><Told name="Missing" value={text} formula={CHECK_FORMULA} /></li>)}
          {plan.warnings.map((text) => <li key={text} className="is-warn"><span className="acct-check-mark" aria-label="Warning">!</span><Told name="Note" value={text} formula={CHECK_FORMULA} /></li>)}
          {!plan.blocking.length && <li className="is-ok"><span className="acct-check-mark" aria-label="Passes">✓</span><Told name="Ready" value="Every required field and link is given, and every code is free." formula={CHECK_FORMULA} /></li>}
        </ul>
      </section>
    </>
  );
}

function CheckMain({ plan }: { plan: OnboardingPlan }) {
  return (
    <>
      <section className="acct-section">
        <h4>Records</h4>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Record</th><th>Name</th><th>Status</th><th>Code</th><th>Values</th></tr></thead>
            <tbody>
              {plan.records.map((row) => (
                <tr key={row.ref}>
                  <td>{row.label}</td>
                  <td><Told name={`${row.label} name`} value={row.name || 'Not given'} formula={row.isNew ? 'As typed, or named from the records around it.' : 'The record picked, as on file.'} /></td>
                  <td><span className="acct-pill">{row.isNew ? 'New' : 'On file'}</span></td>
                  <td className="acct-nowrap"><Told name={`${row.label} code`} value={row.code} formula={row.isNew ? 'As typed, or made from the type and name, numbered past any code on file.' : 'The record on file.'} /></td>
                  <td><Told name={`${row.label} values`} value={row.isNew ? (row.fields.map((field) => `${field.name}: ${field.value}`).join('; ') || 'None') : 'Not changed'} formula={row.isNew ? `Written from the Manual source, holding from ${plan.valuesFrom}.` : 'A record on file is linked to, not changed.'} /></td>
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
                  <td><Told name="Relationship" value={link.name} formula={`The relationship type ${link.code}, written from ${plan.valuesFrom}.`} /></td>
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

function CreatedMain({ plan, created, onAgain }: { plan: OnboardingPlan; created: CreatedRecord[]; onAgain: () => void }) {
  const label = new Map(plan.records.map((row) => [row.ref, row.label]));
  return (
    <section className="acct-section">
      <h4>Created<span className="acct-aside"><Told name="Created" value={created.length} formula="The records written by Create." /></span></h4>
      <p className="onb-help">{plan.title}. Open a record to add more of its fields, or start another.</p>
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Record</th><th>Name</th><th>Code</th></tr></thead>
          <tbody>
            {created.map((row) => (
              <tr key={row.id}>
                <td>{label.get(row.ref) || row.domain}</td>
                <td><a href={`${domainHref(row.domain)}/${row.id}`}><Told name="Created record" value={row.name} formula="The record as created. Open it to see and edit every field." /></a></td>
                <td className="acct-nowrap"><Told name="Code" value={row.code} formula="The code it was created with." /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="acct-actions"><button type="button" className="btn btn-primary" onClick={onAgain}>Set up another</button></div>
    </section>
  );
}

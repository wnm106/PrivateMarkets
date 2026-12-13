'use client';

/**
 * The Match rules tab: one fund's cash match rules. What waits for a controller first, with the
 * backtest each was proposed on; then the rules in the order they run and what each did this
 * period; a rule tried against past periods and proposed; and the client's cash rule finder.
 * Approving is maker-checker: the platform refuses the person who proposed a rule (docs/CASH_RULES.md).
 * Every value answers right-click: a rule's own attribute opens its sources, a count or a backtest
 * figure opens how it is worked out.
 */
import { useEffect, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { cents, moveRule, saveCashRules, type CashRec } from '../lib/cash-rec';
import {
  askFinder, backtestDraft, decideRule, EMPTY_DRAFT, KEY_LABEL, proposeDraft, ruleWords, setUpFinder, SHAPE_LABEL, STATE_LABEL, STATE_TONE,
  type Backtest, type BacktestPair, type FinderStatus, type RuleAction, type RuleBook, type RuleDraft, type RuleEvidence, type RuleListing,
} from '../lib/cash-rules';
import { fmtDay } from '../lib/format';
import { recordHref } from '../lib/routes';
import { cashRecView, type Ctx, type Scope } from '../lib/view';
import { bind, Bound, Derived, Facts, Section, Spinner, type Derivation } from './common';

const PERIODS = 4;

/** A number typed into the Try a rule form: what it sets in the rule. */
const fieldHow = (name: string, value: string, meaning: string): Derivation => ({ title: name, value: value || 'Blank', formula: meaning });

const ruleBind = (rule: { id: string; name: string }, code: string, name: string) => bind(rule.id, 'CASH_MATCH_RULE', code, name, rule.name)!;

/** A count from a rule's work this period, opened as what it counts. */
const statHow = (rule: RuleListing, what: string, value: number, formula: string): Derivation => ({ title: `${rule.name}: ${what}`, value: String(value), formula });

/** One backtest figure, with the periods it adds up. */
function evidenceHow(title: string, value: string, formula: string, periods: NonNullable<RuleEvidence['periods']>, pick: (row: NonNullable<RuleEvidence['periods']>[number]) => string): Derivation {
  return { title, value, formula, rows: periods.map((row) => ({ label: `${row.fund} · ${fmtDay(row.periodEnd)}`, sub: row.readAt === 'CERTIFIED' ? 'As certified' : 'Period now closing', value: pick(row) })) };
}

function pairRows(pairs: BacktestPair[]): Derivation['rows'] {
  return pairs.map((pair) => ({
    label: `${pair.bank.map((b) => b.description || b.counterparty).join(' + ')} → ${pair.flows.map((f) => f.position).join(' + ') || 'no cash flow'}`,
    sub: `${pair.fund} · ${fmtDay(pair.periodEnd)}${pair.why ? ` · ${pair.why}` : ''}`,
    value: cents(pair.bank.reduce((sum, b) => sum + b.amount, 0)),
  }));
}

/** The backtest a rule was proposed on, or one just run, as a small table of periods. */
function EvidenceTable({ name, evidence }: { name: string; evidence: RuleEvidence | null | undefined }) {
  if (!evidence?.totals) return <p className="x-note">No backtest is kept on this rule.</p>;
  const t = evidence.totals;
  const periods = evidence.periods ?? [];
  const fig = (what: string, value: number | string, formula: string, pick: (row: (typeof periods)[number]) => string) => (
    <Derived name={`${name}: ${what}`} how={() => evidenceHow(`${name}: ${what}`, String(value), formula, periods, pick)}>{value}</Derived>
  );
  return (
    <>
      <div className="x-evfacts">
        <span>Cleared {fig('cleared', t.cleared, 'Breaks the rule pairs that a person made by hand or that nothing approved touches, over the periods read.', (r) => String(r.cleared))}</span>
        <span>Hand pairs made again {fig('hand pairs reproduced', t.handReproduced, 'Pairs people made by hand that the rule makes the same way.', (r) => String(r.handReproduced))}</span>
        <span className={t.wrong ? 'x-dn' : ''}>Wrong pairs {fig('wrong pairs', t.wrong, 'Pairs that differ from a pair people approved, or repeat a pair people unmatched. A rule with any is not proposed by the finder.', (r) => String(r.wrong))}</span>
        <span>Periods {fig('periods with pairs', `${t.periodsWithPairs} of ${t.periodsRead}`, 'Periods in which the rule cleared at least one break, of the periods read.', (r) => (r.cleared ? 'Cleared' : 'None'))}</span>
        <span>Stood down {fig('stood down', t.ambiguous, 'Times the rule found two equally good candidates and paired neither.', (r) => String(r.ambiguous))}</span>
        {t.explainedCount > 0 && <span>Explained {fig('explained differences', cents(t.explainedTotal), 'Differences the rule explains, booked as bank adjustments with its reason when the pairs are approved.', () => '')}</span>}
      </div>
      {(evidence.verdict?.notes ?? []).length > 0 && <ul className="x-list x-evnotes">{evidence.verdict!.notes.map((note) => <li key={note}>{note}</li>)}</ul>}
    </>
  );
}

/** With the whole firm selected: each fund that reconciles cash, to choose and open its rules. */
export function FirmRulesList({ ctx, scope, onSelectFund }: { ctx: Ctx; scope: Scope; onSelectFund: (fundId: string) => void }) {
  const v = cashRecView(ctx, scope);
  if (!v.rows.length) return <p className="x-empty">No fund in view has a bank account to reconcile, so there are no match rules to show.</p>;
  const how = (fund: string, what: string, value: string, periodEnd: string): Derivation => ({ title: `${fund}: ${what}`, value, formula: `From the fund’s cash reconciliation for the period ending ${fmtDay(periodEnd)}. Choose the fund to see its rules and what each did.` });
  return (
    <>
      <p className="x-note">Match rules belong to a fund. Choose a fund to see its rules, the rules waiting for a decision and the rule finder.</p>
      <div className="x-frame">
        <table className="da-grid fit x-table">
          <thead><tr><th>Fund</th><th>Period end</th><th className="num">Proposed pairs</th><th className="num">Open bank items</th><th className="num">Open cash flows</th></tr></thead>
          <tbody>
            {v.rows.map((r) => (
              <tr key={r.rec.fundId}>
                <td><button type="button" className="x-linkbtn" onClick={() => onSelectFund(r.rec.fundId)} title="Open this fund’s match rules">{r.fund}</button></td>
                <td>{fmtDay(r.rec.periodEnd)}</td>
                <td className="num"><Derived name={`${r.fund} proposed pairs`} how={() => how(r.fund, 'proposed pairs', String(r.rec.proposed), r.rec.periodEnd)}>{r.rec.proposed}</Derived></td>
                <td className="num"><Derived name={`${r.fund} open bank items`} how={() => how(r.fund, 'open bank transactions', String(r.rec.openTxns), r.rec.periodEnd)}>{r.rec.openTxns}</Derived></td>
                <td className="num"><Derived name={`${r.fund} open cash flows`} how={() => how(r.fund, 'open cash flows', String(r.rec.openFlows), r.rec.periodEnd)}>{r.rec.openFlows}</Derived></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function CashRulesTab({ rec, book, finder, error, editable, onSaved, onRetry }: {
  rec: CashRec | null; book: RuleBook | null; finder: FinderStatus | null; error: string | null; editable: boolean;
  onSaved: () => Promise<void>; onRetry: () => void;
}) {
  const host = useSurfaceHost();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<RuleDraft>(EMPTY_DRAFT);
  const [trial, setTrial] = useState<Backtest | null>(null);
  const [reason, setReason] = useState('');
  const [focus, setFocus] = useState('');
  useEffect(() => { setTrial(null); }, [draft]);

  if (error && !book) return <div className="x-error" role="alert">Could not read the match rules: {error} <button className="btn btn-sm" onClick={onRetry}>Try again</button></div>;
  if (!book || !rec) return <div className="x-empty" role="status"><Spinner /> Reading the match rules…</div>;

  const fundId = rec.fundId;
  const locked = Boolean(busy) || !editable;
  const canApprove = book.viewer?.canApprove ?? false;
  const act = async (what: string, work: () => Promise<void>, reload = true) => {
    setBusy(what); setFailed(null);
    try { await work(); if (reload) await onSaved(); } catch (caught) { setFailed(caught instanceof Error ? caught.message : 'Could not save.'); } finally { setBusy(null); }
  };
  const decide = (rule: RuleListing, action: RuleAction) => act(`${action}:${rule.id}`, async () => {
    await decideRule(host, fundId, rule.id, action, notes[rule.id] ?? null, action === 'APPROVE' && !rule.pending ? rec.periodEnd : null);
    setNotes((now) => ({ ...now, [rule.id]: '' }));
  });

  const waiting = book.rules.filter((r) => r.state === 'PROPOSED' || r.pending);
  const running = book.rules.filter((r) => r.state !== 'PROPOSED');
  const shadowPairs = rec.shadow ?? [];
  const fundRules = rec.rules.filter((r) => r.level !== 'CLIENT');
  const recRule = new Map(rec.rules.map((r) => [r.id, r]));
  const set = (key: keyof RuleDraft) => (value: string | boolean) => setDraft((now) => ({ ...now, [key]: value }));
  const noteFor = (rule: RuleListing, placeholder: string) => (
    <input className="x-rulenote" value={notes[rule.id] ?? ''} placeholder={placeholder} aria-label={`Note on ${rule.name}`} disabled={locked} onChange={(event) => setNotes((now) => ({ ...now, [rule.id]: event.target.value }))} />
  );

  const countHow = (title: string, rows: RuleListing[], formula: string): Derivation => ({ title, value: String(rows.length), formula, rows: rows.map((r) => ({ label: r.name, sub: ruleWords(r), value: STATE_LABEL[r.state], bind: ruleBind(r, 'RULE_STATE', 'Rule State') })) });

  return (
    <div className="x-rules">
      {!editable && <p className="x-note">You can read these rules. Proposing and switching rules needs permission to edit records.</p>}
      {failed && <div className="x-error" role="alert">{failed}</div>}
      <Facts items={[
        { label: 'Waiting for a decision', tone: waiting.length ? 'dn' : null, value: <Derived name="Rules waiting for a decision" how={() => countHow('Waiting for a decision', waiting, 'Rules proposed and changes to rules in use that no controller has decided. They pair nothing until approved.')}>{waiting.length}</Derived> },
        { label: 'On', value: <Derived name="Rules on" how={() => countHow('Rules on', running.filter((r) => r.state === 'ON'), 'Rules that propose pairs this period.')}>{running.filter((r) => r.state === 'ON').length}</Derived> },
        { label: 'In shadow', value: <Derived name="Rules in shadow" how={() => countHow('Rules in shadow', running.filter((r) => r.state === 'SHADOW'), 'Approved rules running beside the others, saying what they would pair, before they are turned on.')}>{running.filter((r) => r.state === 'SHADOW').length}</Derived> },
        { label: 'Would pair in shadow', value: <Derived name="Pairs rules in shadow would make" how={() => ({ title: 'Would pair in shadow', value: String(shadowPairs.length), formula: `Pairs the rules in Shadow would make among what is still open for the period ending ${fmtDay(rec.periodEnd)}.`, rows: shadowPairs.map((p) => ({ label: p.ruleName, sub: `${p.bankTxnIds.length} bank · ${p.flowIds.length} cash flow${p.flowIds.length === 1 ? '' : 's'}`, value: cents(p.bankAmount) })) })}>{shadowPairs.length}</Derived> },
        { label: 'Turned down', value: <Derived name="Rules turned down" how={() => ({ title: 'Turned down', value: String(book.retired.length), formula: 'Client rules a controller rejected or retired, with why. The rule finder reads these so it does not propose them again.', rows: book.retired.map((r) => ({ label: r.name, sub: r.why ?? '', value: 'Retired', bind: ruleBind(r, 'RULE_DECISION_NOTE', 'Decision Note') })) })}>{book.retired.length}</Derived> },
      ]} />

      <Section title="Waiting for a decision" aside={canApprove ? 'Approve a rule someone else proposed. It runs in shadow for a close before it is turned on.' : 'Deciding needs the accounting approve right.'}>
        {waiting.length ? (
          <div className="x-rulecards">
            {waiting.map((rule) => {
              const pending = rule.pending;
              const mine = Boolean(book.viewer?.id && (pending?.proposedBy ?? rule.proposedBy) === book.viewer.id);
              return (
                <article key={rule.id} className="x-rulecard">
                  <header>
                    <a href={host.href(recordHref('CASH_MATCH_RULE', rule.id))}><b>{rule.name}</b></a>
                    <span className={`da-st ${pending ? 'near' : 'na'}`}>{pending ? 'Change to a rule in use' : 'New rule'}</span>
                    <Bound target={ruleBind(rule, 'RULE_LEVEL', 'Rule Level')} value={rule.level}><span className="da-st na">{rule.level === 'CLIENT' ? 'Client rule' : 'Fund rule'}</span></Bound>
                  </header>
                  <p><Bound target={ruleBind(rule, 'RULE_SPEC', 'Rule Spec')} value={ruleWords(rule)}>{ruleWords(rule)}</Bound></p>
                  {pending && (
                    <p className="x-note">
                      <Bound target={ruleBind(rule, 'RULE_PENDING', 'Pending Change')} value={`${pending.dateDays} business days, ${cents(pending.amountTolerance)}, up to ${pending.maxItems}`}>
                        Becomes {pending.dateDays} business day{pending.dateDays === 1 ? '' : 's'}, {cents(pending.amountTolerance)} tolerance, up to {pending.maxItems} item{pending.maxItems === 1 ? '' : 's'}.
                      </Bound>{' '}
                      {pending.loosens ? `It loosens the rule, so it needs two approvers: ${pending.approvals.length} so far.` : 'It tightens the rule: one approver.'}
                    </p>
                  )}
                  <EvidenceTable name={rule.name} evidence={pending ? pending.evidence : rule.evidence} />
                  <div className="x-ruleacts">
                    {noteFor(rule, 'Note (required to reject)')}
                    <button type="button" className="btn btn-sm btn-primary" disabled={locked || !canApprove || mine} onClick={() => void decide(rule, 'APPROVE')}>{busy === `APPROVE:${rule.id}` ? <><Spinner />Approving…</> : pending ? 'Approve change' : 'Approve to shadow'}</button>
                    <button type="button" className="btn btn-sm" disabled={locked || !canApprove || mine} onClick={() => void decide(rule, 'REJECT')}>{busy === `REJECT:${rule.id}` ? <><Spinner />Rejecting…</> : 'Reject'}</button>
                  </div>
                  {mine && <p className="x-note">You proposed this, so another controller decides it.</p>}
                </article>
              );
            })}
          </div>
        ) : <p className="x-empty">Nothing waits for a decision. Proposed rules appear here with the backtest they were proposed on.</p>}
      </Section>

      <Section title="Rules in order" aside="Top to bottom. The first rule that fits wins.">
        <div className="x-frame">
          <table className="da-grid fit x-table">
            <thead><tr><th>#</th><th>Rule</th><th>State</th><th className="num">Proposed</th><th className="num">Approved</th><th className="num">Would pair</th><th className="num">Stood down</th><th className="num">Unmatched</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {running.map((rule, index) => {
                const own = recRule.get(rule.id);
                const fundRule = rule.level !== 'CLIENT' && own;
                const at = fundRules.findIndex((r) => r.id === rule.id);
                const s = rule.stats ?? { proposed: 0, approved: 0, shadow: 0, ambiguous: 0, unmatched: 0 };
                const stateChip = <span className={`da-st ${STATE_TONE[rule.state]}`}>{STATE_LABEL[rule.state]}</span>;
                return (
                  <tr key={rule.id}>
                    <th scope="row" className="date">{index + 1}</th>
                    <td>
                      <span className="x-name"><span>{own?.persisted ? <a href={host.href(recordHref('CASH_MATCH_RULE', rule.id))}>{rule.name}</a> : rule.name}{rule.level === 'CLIENT' ? ' · client' : ''}</span>
                      <small>{own?.persisted && rule.kind === 'CUSTOM' ? <Bound target={ruleBind(rule, 'RULE_SPEC', 'Rule Spec')} value={ruleWords(rule)}>{ruleWords(rule)}</Bound> : ruleWords(rule)}{own && !own.persisted ? ' Standard rule: saved on the fund the first time the rules change.' : ''}{rule.firstPeriod ? ` From the period ending ${fmtDay(rule.firstPeriod)}.` : ''}</small></span>
                    </td>
                    <td>{own?.persisted ? <Bound target={ruleBind(rule, rule.level === 'CLIENT' ? 'RULE_STATE' : 'RULE_ENABLED', rule.level === 'CLIENT' ? 'Rule State' : 'Rule Enabled')} value={STATE_LABEL[rule.state]}>{stateChip}</Bound> : stateChip}</td>
                    <td className="num"><Derived name={`${rule.name} proposed`} how={() => statHow(rule, 'proposed', s.proposed, 'Pairs the rule proposes this period that no one has approved.')}>{s.proposed}</Derived></td>
                    <td className="num"><Derived name={`${rule.name} approved`} how={() => statHow(rule, 'approved', s.approved, 'Pairs the rule made that a person approved, this period.')}>{s.approved}</Derived></td>
                    <td className="num"><Derived name={`${rule.name} would pair`} how={() => statHow(rule, 'would pair in shadow', s.shadow, 'Pairs the rule would make if it were on, among what is still open. Only a rule in Shadow has any.')}>{s.shadow}</Derived></td>
                    <td className="num"><Derived name={`${rule.name} stood down`} how={() => statHow(rule, 'stood down', s.ambiguous, 'Times the rule found two equally good candidates and paired neither. A pairing key makes it surer.')}>{s.ambiguous}</Derived></td>
                    <td className={`num${s.unmatched ? ' x-dn' : ''}`}><Derived name={`${rule.name} unmatched`} how={() => statHow(rule, 'unmatched by people', s.unmatched, 'Pairs the rule made this period that a person approved and later unmatched.')}>{s.unmatched}</Derived></td>
                    <td className="act"><div className="x-ruleacts">
                      {fundRule && (
                        <>
                          <button type="button" className="btn btn-sm" disabled={locked || at <= 0} aria-label={`Move ${rule.name} up`} onClick={() => void act('move', () => saveCashRules(host, rec, moveRule(fundRules, rule.id, -1)))}>↑</button>
                          <button type="button" className="btn btn-sm" disabled={locked || at < 0 || at === fundRules.length - 1} aria-label={`Move ${rule.name} down`} onClick={() => void act('move', () => saveCashRules(host, rec, moveRule(fundRules, rule.id, 1)))}>↓</button>
                          <label className="x-oncheck"><input type="checkbox" checked={own.enabled} disabled={locked} onChange={(event) => void act('on', () => saveCashRules(host, rec, fundRules.map((r) => (r.id === rule.id ? { ...r, enabled: event.target.checked } : r))))} />On</label>
                        </>
                      )}
                      {rule.level === 'CLIENT' && (
                        <>
                          {(rule.state === 'SHADOW' || rule.state === 'OFF') && <button type="button" className="btn btn-sm btn-primary" disabled={locked || !canApprove} onClick={() => void decide(rule, 'TURN_ON')}>{busy === `TURN_ON:${rule.id}` ? <><Spinner />Turning on…</> : 'Turn on'}</button>}
                          {rule.state === 'ON' && <button type="button" className="btn btn-sm" disabled={locked} onClick={() => void decide(rule, 'TURN_OFF')}>Turn off</button>}
                          {noteFor(rule, 'Why, to retire')}
                          <button type="button" className="btn btn-sm" disabled={locked} onClick={() => void decide(rule, 'RETIRE')}>Retire</button>
                        </>
                      )}
                    </div></td>
                  </tr>
                );
              })}
              {book.retired.map((rule) => (
                <tr key={rule.id} className="x-retired">
                  <th scope="row" className="date">–</th>
                  <td><span className="x-name"><span><a href={host.href(recordHref('CASH_MATCH_RULE', rule.id))}>{rule.name}</a></span><small>{rule.describe}</small></span></td>
                  <td><Bound target={ruleBind(rule, 'RULE_STATE', 'Rule State')} value="Retired"><span className="da-st na">Retired</span></Bound></td>
                  <td colSpan={6}><Bound target={ruleBind(rule, 'RULE_DECISION_NOTE', 'Decision Note')} value={rule.why ?? ''}>{rule.why || 'No reason recorded.'}</Bound></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Try a rule" aside={`Replays the rule over this fund's last ${PERIODS} periods, earlier ones as certified.`}>
        <form className="x-form x-ruleform" onSubmit={(event) => { event.preventDefault(); void act('backtest', async () => setTrial(await backtestDraft(host, fundId, draft, PERIODS)), false); }}>
          <div className="x-formgrid">
            <label>Name<input value={draft.name} placeholder="Wilmington withholding" onChange={(e) => set('name')(e.target.value)} /></label>
            <label>Counterparty<input value={draft.counterparty} placeholder="As the bank gives it" onChange={(e) => set('counterparty')(e.target.value)} /></label>
            <label>Description says<input value={draft.words} placeholder="Words, separated by commas" onChange={(e) => set('words')(e.target.value)} /></label>
            <label>Cash flow type<input value={draft.flowType} placeholder="Interest, Principal" onChange={(e) => set('flowType')(e.target.value)} /></label>
            <label>Shape<select value={draft.shape} onChange={(e) => set('shape')(e.target.value)}>{Object.entries(SHAPE_LABEL).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
            <label>Pairing key<select value={draft.key} onChange={(e) => set('key')(e.target.value)}>{Object.entries(KEY_LABEL).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
            <label>Business days apart<Derived name="Business days apart" how={() => fieldHow('Business days apart', draft.dateDays, 'How many business days the bank date may differ from the cash flow date. 0 is the same day.')}><input inputMode="numeric" value={draft.dateDays} onChange={(e) => set('dateDays')(e.target.value)} /></Derived></label>
            <label>Most items<Derived name="Most items" how={() => fieldHow('Most items', draft.maxItems, 'The most cash flows one bank line may pay (several cash flows) or bank lines one cash flow may be settled in (split).')}><input inputMode="numeric" value={draft.maxItems} onChange={(e) => set('maxItems')(e.target.value)} /></Derived></label>
            <label>Tolerance ($)<Derived name="Tolerance ($)" how={() => fieldHow('Tolerance ($)', draft.amountTolerance, 'Dollars the bank amount and the cash flows may differ by. One cent is exact.')}><input inputMode="decimal" value={draft.amountTolerance} onChange={(e) => set('amountTolerance')(e.target.value)} /></Derived></label>
            <label>Tolerance (%)<Derived name="Tolerance (%)" how={() => fieldHow('Tolerance (%)', draft.amountPct, 'Percent the amounts may differ by, on top of the dollar tolerance. Leave it blank when a reason explains the difference.')}><input inputMode="decimal" value={draft.amountPct} placeholder="None" onChange={(e) => set('amountPct')(e.target.value)} /></Derived></label>
            <label>Difference reason<input value={draft.reason} placeholder="Withholding tax" onChange={(e) => set('reason')(e.target.value)} /></label>
            <label>Difference up to (%)<Derived name="Difference up to (%)" how={() => fieldHow('Difference up to (%)', draft.maxPct, 'The largest share of the cash flow the reason may explain, such as 15 for withholding tax.')}><input inputMode="decimal" value={draft.maxPct} placeholder="15" onChange={(e) => set('maxPct')(e.target.value)} /></Derived></label>
            <label className="x-check"><input type="checkbox" checked={draft.bankAfterOnly} onChange={(e) => set('bankAfterOnly')(e.target.checked)} />Bank never before the cash flow</label>
            <label className="x-check"><input type="checkbox" checked={draft.first} onChange={(e) => set('first')(e.target.checked)} />Check before the rules in place</label>
          </div>
          <div className="x-acts">
            <button type="submit" className="btn btn-sm btn-primary" disabled={Boolean(busy)}>{busy === 'backtest' ? <><Spinner />Testing…</> : 'Backtest'}</button>
            <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => { setDraft(EMPTY_DRAFT); setReason(''); }}>Clear</button>
          </div>
          {trial && (
            <div className="x-trial">
              <p className="x-note">{trial.rule.describe}</p>
              <EvidenceTable name={trial.rule.name} evidence={{ totals: trial.totals, verdict: trial.verdict, periods: trial.periods }} />
              {trial.wrongPairs.length > 0 && (
                <p className="x-note x-dn">
                  <Derived name="Wrong pairs" how={() => ({ title: 'Wrong pairs', value: String(trial.totals.wrong), formula: 'Pairs the rule would make that differ from what people decided.', rows: pairRows(trial.wrongPairs) })}>{trial.wrongPairs.length} wrong pair{trial.wrongPairs.length === 1 ? '' : 's'} listed</Derived>: {trial.wrongPairs[0].why}
                </p>
              )}
              {trial.samples.length > 0 && <p className="x-note"><Derived name="Sample pairs" how={() => ({ title: 'Pairs it would make', value: String(trial.samples.length), formula: 'Pairs the rule makes that nothing approved touches: the breaks it would clear.', rows: pairRows(trial.samples) })}>{trial.samples.length} sample pair{trial.samples.length === 1 ? '' : 's'}</Derived> it would clear.</p>}
              <div className="x-ruleacts">
                <input className="x-rulenote" value={reason} placeholder="What the rule is for, for the controller" aria-label="Why propose this rule" onChange={(e) => setReason(e.target.value)} />
                <button type="button" className="btn btn-sm btn-primary" disabled={locked} onClick={() => void act('propose', async () => { await proposeDraft(host, fundId, draft, PERIODS, reason); setDraft(EMPTY_DRAFT); setReason(''); })}>{busy === 'propose' ? <><Spinner />Proposing…</> : 'Propose rule'}</button>
              </div>
              {!trial.verdict.meetsBar && <p className="x-note x-warn">It does not meet the bar the rule finder holds to. A controller sees the same evidence.</p>}
            </div>
          )}
        </form>
      </Section>

      <Section title="Rule finder" aside="Reads what stays unmatched, tests rules and proposes the ones that pass.">
        <div className="x-finder">
          {!finder?.ready ? (
            <>
              <p className="x-note">The rule finder is not set up for this client. Setting it up adds the Cash rule finder agent and publishes the Cash rule review workflow.</p>
              <div className="x-acts"><button type="button" className="btn btn-sm btn-primary" disabled={locked || finder?.canManage === false} onClick={() => void act('setup', () => setUpFinder(host))}>{busy === 'setup' ? <><Spinner />Setting up…</> : 'Set up the rule finder'}</button></div>
            </>
          ) : (
            <>
              <div className="x-ruleacts">
                <input className="x-rulenote" value={focus} placeholder="What to look at (optional)" aria-label="What the rule finder looks at" onChange={(e) => setFocus(e.target.value)} />
                <button type="button" className="btn btn-sm btn-primary" disabled={locked} onClick={() => void act('ask', async () => { await askFinder(host, fundId, PERIODS, focus); setFocus(''); })}>{busy === 'ask' ? <><Spinner />Starting…</> : 'Find rules for this fund'}</button>
              </div>
              {finder.runs.length ? (
                <ul className="x-list">
                  {finder.runs.map((run) => <li key={run.id}><span className="da-st na">{run.status.toLowerCase().replace(/_/g, ' ')}</span> {run.startedAt ? fmtDay(run.startedAt.slice(0, 10)) : ''}{run.summary ? ` · ${run.summary}` : ''}</li>)}
                </ul>
              ) : <p className="x-note">No run yet. A run proposes rules here, under Waiting for a decision.</p>}
            </>
          )}
        </div>
      </Section>
    </div>
  );
}

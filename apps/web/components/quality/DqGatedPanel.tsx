'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { InspectValue } from '@/components/detail/InspectValue';
import { StoredValueText } from '@/components/detail/StoredValueText';
import { valueBind } from '@/lib/dq-derivations';
import { domainLabel, formatDay } from '@/lib/dq-model';
import { groupByEntityType } from '@/lib/dq-groups';
import { recordViewHref } from '@/lib/record-surfaces';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import {
  DECIDE_GATE_HOLD_MUTATION,
  DQ_GATE_HOLDS_QUERY,
  gateFigures,
  sortGateRules,
  sourceLabel,
  wonLabel,
  type GateHold,
  type GateRule,
  type GateSummary,
} from '@/lib/dq-gate';

const HOLD_PAGE = 50;

interface Scope {
  domainCode: string;
  entityId?: string;
  mine: boolean;
  fromDate: string;
  toDate: string;
  knownAt: string | null;
}

const STATUS_TEXT: Record<string, string> = {
  OPEN: 'Held',
  RAISED: 'Held, raised with the source',
  CLEARED: 'Cleared: the source sent a passing value',
  ACCEPTED: 'Accepted as a manual value',
  KEPT: 'Golden value kept',
};

/**
 * The Gated rows of the Quality tab: one row per gating rule, grouped by entity
 * type, with what it holds now. Opening a row lists each held value beside the
 * value that won instead, with Accept held value, Keep golden and Raise with source.
 */
export function DqGatedPanel({ summary, scope, query, onChanged }: {
  summary: GateSummary | null;
  scope: Scope;
  /** The panel's search box, matched against rule, code and attribute. */
  query: string;
  onChanged: () => void;
}) {
  const [openRule, setOpenRule] = useState<string | null>(null);
  const figures = useMemo(() => (summary ? gateFigures(summary, scope) : null), [summary, scope]);
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase();
    const rules = sortGateRules(summary?.rules ?? []).filter((rule) =>
      !words || [rule.ruleName, rule.ruleCode, rule.attributeName, rule.attributeCode].some((text) => (text || '').toLowerCase().includes(words)));
    return groupByEntityType(rules, (rule) => rule.domainCode, domainLabel);
  }, [summary, query]);

  if (!summary || !figures) return <div className="dq-empty">Loading gating rules…</div>;
  if (summary.gatingRules === 0) {
    return <div className="dq-empty">No rule gates the golden source here. Open a rule on the Rules tab and turn on Gate golden values to hold failing source values back.</div>;
  }
  if (groups.length === 0) return <div className="dq-empty">No gating rule matches this search.</div>;

  return (
    <>
      {groups.map((group) => (
        <div className="dq-type" key={group.code || 'all'}>
          <div className="dq-type-head">
            <h2>{group.code ? domainLabel(group.code) : 'All types'}</h2>
            <span className="dq-type-meta">
              <Derived name="Gating rules listed" how={() => ({
                title: 'Gating rules listed',
                value: group.items.length.toLocaleString(),
                formula: 'The gating rules for this entity type, with the values each holds now.',
                rows: group.items.map((rule) => ({ label: rule.ruleName, value: `${rule.held.toLocaleString()} held`, how: figures.ruleHeld(rule) })),
              })}>
                <span>{group.items.length.toLocaleString()} gating {group.items.length === 1 ? 'rule' : 'rules'}</span>
              </Derived>
            </span>
          </div>
          <div className="dq-grid dq-qual">
            <div />
            <div>Rule</div>
            <div>Held</div>
            <div>Source</div>
            <div>Won instead</div>
            <div>Change</div>
          </div>
          {group.items.map((rule) => {
            const open = openRule === rule.ruleId;
            return (
              <div className="dq-line" key={rule.ruleId}>
                <button type="button" className="dq-open dq-qual" aria-expanded={open} onClick={() => setOpenRule(open ? null : rule.ruleId)}>
                  <span>{open ? '▾' : '▸'}</span>
                  <span className="dq-name">
                    {rule.ruleName}
                    <span className="dq-sub">{rule.ruleCode} · {rule.attributeName || rule.attributeCode}</span>
                  </span>
                  <Derived name="Held" className={`dq-num ${rule.held ? 'dq-bad' : 'dq-good'}`} how={figures.ruleHeld(rule)}>{rule.held.toLocaleString()}</Derived>
                  <Derived name="Source" how={figures.ruleSource(rule)}>
                    {rule.sources[0] ? sourceLabel(rule.sources[0]) : '—'}{rule.sources.length > 1 ? ` +${rule.sources.length - 1}` : ''}
                  </Derived>
                  <Derived name="Won instead" how={figures.ruleWon(rule)}>{wonLabel(rule)}</Derived>
                  <Derived name="Change" how={figures.ruleChange(rule)}>{rule.opened.toLocaleString()} new · {rule.cleared.toLocaleString()} cleared</Derived>
                </button>
                {open && <GateHolds rule={rule} scope={scope} heldValue={figures.heldValue} onChanged={onChanged} />}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

function GateHolds({ rule, scope, heldValue, onChanged }: {
  rule: GateRule;
  scope: Scope;
  heldValue: (hold: GateHold) => () => Derivation;
  onChanged: () => void;
}) {
  const [holds, setHolds] = useState<GateHold[] | null>(null);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(HOLD_PAGE);
  const [error, setError] = useState('');
  const [token, setToken] = useState(0);

  useEffect(() => {
    let live = true;
    void graphqlQuery<{ dqGateHolds: { total: number; holds: GateHold[] } }>(DQ_GATE_HOLDS_QUERY, {
      ruleId: rule.ruleId,
      domainCode: scope.domainCode || null,
      fromDate: scope.fromDate,
      toDate: scope.toDate,
      knowledgeDate: scope.knownAt,
      entityId: scope.entityId || null,
      mine: scope.mine || null,
      limit,
      offset: 0,
    }, 'network-only').then(({ data, error: failed }) => {
      if (!live) return;
      if (failed || !data) setError(failed?.message || 'The held values could not be read.');
      else {
        setError('');
        setHolds(data.dqGateHolds.holds);
        setTotal(data.dqGateHolds.total);
      }
    });
    return () => { live = false; };
  }, [rule.ruleId, scope, limit, token]);

  const changed = useCallback(() => {
    setToken((value) => value + 1);
    onChanged();
  }, [onChanged]);

  return (
    <div className="dq-detail">
      {rule.ruleDescription && <p>{rule.ruleDescription}</p>}
      <p>Each value below came from a source ahead of the golden one and failed this rule, so it was held and the next source won. Accept held value saves it as a manual value; Keep golden closes the hold; Raise with source marks it as taken up with the sender.</p>
      {error && <div className="dq-empty">{error}</div>}
      {!error && !holds && <div className="dq-empty">Loading held values…</div>}
      {holds && holds.length === 0 && <div className="dq-empty">Nothing is held by this rule, and no hold opened or closed between {formatDay(scope.fromDate)} and {formatDay(scope.toDate)}.</div>}
      {holds && holds.length > 0 && (
        <div className="ex-card">
          <div className="ex-grid ex-grid-head">
            <div>Record</div>
            <div>Held value · golden value</div>
            <div>Decision</div>
          </div>
          {holds.map((hold) => <HoldRow key={hold.id} hold={hold} asOf={scope.toDate} heldHow={heldValue(hold)} onDone={changed} />)}
          {total > holds.length && (
            <button type="button" className="dq-more" onClick={() => setLimit((count) => count + HOLD_PAGE)}>
              Show more ({(total - holds.length).toLocaleString()} remaining)
            </button>
          )}
          <div className="ex-foot">Keep golden asks for a reason, kept with the hold. A value you keep is not held again unless the source sends a different one.</div>
        </div>
      )}
    </div>
  );
}

function HoldRow({ hold, asOf, heldHow, onDone }: { hold: GateHold; asOf: string; heldHow: () => Derivation; onDone: () => void }) {
  const [prompt, setPrompt] = useState<'ACCEPT' | 'KEEP' | 'RAISE' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const record = { id: hold.entityId, entityName: hold.entityName, domainCode: hold.domainCode };
  const bind = valueBind(record, hold.attributeCode, hold.attributeName, asOf);

  const confirm = async () => {
    if (!prompt) return;
    if ((prompt === 'KEEP' || prompt === 'ACCEPT') && !note.trim()) {
      setMessage('Add a short reason.');
      return;
    }
    setBusy(true);
    setMessage('');
    let problem: string | undefined;
    if (prompt === 'ACCEPT') {
      // A manual value wins the waterfall; the next decision closes the hold as accepted.
      const result = await graphqlMutation<{ submitManualOverride: { success: boolean; errors: Array<{ message: string }> } }>(
        `mutation AcceptHeldValue($input: ManualOverrideInput!) {
          submitManualOverride(input: $input) { success errors { message } }
        }`,
        { input: { entityId: hold.entityId, attributeCode: hold.attributeCode, value: hold.heldValue ?? '', validFrom: asOf, overrideReason: note.trim() } },
      );
      problem = result.error?.message || result.data?.submitManualOverride?.errors?.[0]?.message
        || (result.data?.submitManualOverride?.success ? undefined : 'The held value was not saved.');
    } else {
      const result = await graphqlMutation<{ decideGateHold: { success: boolean; errors: Array<{ message: string }> } }>(
        DECIDE_GATE_HOLD_MUTATION,
        { holdId: hold.id, action: prompt, note: note.trim() || null },
      );
      problem = result.error?.message || result.data?.decideGateHold?.errors?.[0]?.message
        || (result.data?.decideGateHold?.success ? undefined : 'That decision was not saved.');
    }
    setBusy(false);
    if (problem) {
      setMessage(problem);
      return;
    }
    setPrompt(null);
    setNote('');
    onDone();
  };

  const placeholder = prompt === 'ACCEPT' ? 'Why is the held value right?' : prompt === 'KEEP' ? 'Why keep the golden value?' : 'Note for the source (optional)';
  return (
    <div className="ex-grid ex-row">
      <div>
        <Link href={recordViewHref(hold.domainCode, hold.entityId)} className="ex-rule">{hold.entityName}</Link>
        <div className="dq-sub">
          {hold.sourceName}{hold.pinned ? ' (pinned)' : ''} · {hold.attributeName}
        </div>
      </div>
      <div className="ex-actual">
        <div>
          <InspectValue bind={bind} value={hold.heldValue} onChanged={onDone}>
            <StoredValueText attributeCode={hold.attributeCode} value={hold.heldValue} />
          </InspectValue>
          {' '}
          <Derived name="Held value" how={heldHow}><span className="dq-sub">held, fails {hold.message || 'the rule'}</span></Derived>
        </div>
        <div className="dq-sub">
          {hold.wonSourceCode ? (
            <>
              golden{' '}
              <InspectValue bind={bind} value={hold.wonValue} onChanged={onDone}>
                <StoredValueText attributeCode={hold.attributeCode} value={hold.wonValue} />
              </InspectValue>
              {' '}from {hold.wonSourceName}
            </>
          ) : 'No source passed, so the field is blank'}
        </div>
      </div>
      <div className={`ex-edit${prompt ? '' : ' dq-hold-actions'}`}>
        {!hold.open ? (
          <span className="dq-sub">{STATUS_TEXT[hold.status] || hold.status}{hold.closedAt ? ` · ${formatDay(hold.closedAt.slice(0, 10))}` : ''}{hold.note ? ` · ${hold.note}` : ''}</span>
        ) : prompt ? (
          <>
            <input className="text-input" value={note} placeholder={placeholder} onChange={(event) => setNote(event.target.value)} aria-label="Reason" />
            <button type="button" className="btn btn-sm btn-primary dq-cta" disabled={busy} onClick={confirm}>{busy ? 'Saving…' : 'Confirm'}</button>
            <button type="button" className="btn btn-sm dq-cta" disabled={busy} onClick={() => { setPrompt(null); setMessage(''); }}>Cancel</button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-sm btn-primary dq-cta" onClick={() => setPrompt('ACCEPT')}>Accept held value</button>
            <button type="button" className="btn btn-sm dq-cta" onClick={() => setPrompt('KEEP')}>Keep golden</button>
            <button type="button" className="btn btn-sm dq-cta" disabled={hold.status === 'RAISED'} onClick={() => setPrompt('RAISE')}>
              {hold.status === 'RAISED' ? 'Raised' : 'Raise with source'}
            </button>
          </>
        )}
        {hold.open && hold.status === 'RAISED' && hold.note && !prompt && <div className="dq-sub">{hold.note}</div>}
        {message && <div className="dq-sub">{message}</div>}
      </div>
    </div>
  );
}

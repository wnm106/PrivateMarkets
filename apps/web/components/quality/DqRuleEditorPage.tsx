'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { usePublishViewContext } from '@/lib/view-context';
import { useSurfaceNav } from '@/lib/surface-nav';
import {
  CREATE_DQ_RULE_MUTATION,
  DOMAIN_TYPES_QUERY,
  DQ_RULES_QUERY,
  DQ_RULE_WRITE_ACCESS_QUERY,
  FORK_DQ_RULE_MUTATION,
  SET_DQ_RULE_FOR_CLIENT_MUTATION,
  UPDATE_DQ_RULE_MUTATION,
  graphqlMutation,
  graphqlQuery,
} from '@/lib/graphql';
import { domainLabel } from '@/lib/dq-model';
import { SET_DQ_RULE_GATING_MUTATION } from '@/lib/dq-gate';
import { DqRuleForm, type DqRuleFormData } from '@/components/forms/DqRuleForm';

interface DQRule {
  id: string;
  ruleCode: string;
  ruleName: string;
  domainCode: string | null;
  attributeCode: string | null;
  ruleType: string;
  severity: string;
  ruleExpression: string;
  ruleDescription: string | null;
  isActive: boolean;
  scope: 'SHARED' | 'CLIENT';
  offForClient: boolean;
  offReason: string | null;
  canChange: boolean;
  canSwitch: boolean;
  canFork: boolean;
  ownCopyCode: string | null;
  forkedFromCode: string | null;
  forkedFromName: string | null;
  sharedChangedSinceFork: boolean;
  /** A failing source value of the rule's attribute is held, and the next source wins. */
  gatesGolden: boolean;
}

interface WriteAccess {
  client: boolean;
  shared: boolean;
}

type Payload = { rule: DQRule | null; errors: Array<{ message: string }> };

/**
 * Full-page editor for one data quality rule. Pass no ruleCode to create a new one.
 * A rule the caller may not change is shown read-only; a shared one can be switched
 * off for the caller's client by someone with dq.manage there.
 */
export function DqRuleEditorPage({ ruleCode, basePath = '/admin/dq-rules' }: { ruleCode?: string; basePath?: string }) {
  // The client-facing list is the Rules tab of the Data quality page; the admin list is its own page.
  const LIST_HREF = basePath.startsWith('/admin') ? basePath : '/quality?tab=rules';
  const ruleHref = (code: string) => `${basePath}/${encodeURIComponent(code)}`;
  const router = useRouter();
  const creating = !ruleCode;
  const [rule, setRule] = useState<DQRule | null>(null);
  const [loading, setLoading] = useState(!creating);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<DqRuleFormData | null>(null);
  const [access, setAccess] = useState<WriteAccess | null>(null);
  const [scope, setScope] = useState<'CLIENT' | 'SHARED'>('CLIENT');
  const [switchReason, setSwitchReason] = useState('');
  const [switching, setSwitching] = useState(false);
  /** The client's name for each entity type, so a renamed type reads its name here too. */
  const [typeNames, setTypeNames] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    void graphqlQuery<{ domainTypes: Array<{ domainCode: string; domainName: string }> }>(DOMAIN_TYPES_QUERY, {})
      .then((result) => {
        if (!cancelled && result.data?.domainTypes) {
          setTypeNames(Object.fromEntries(result.data.domainTypes.map((type) => [type.domainCode, type.domainName])));
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const [gating, setGating] = useState(false);

  // Gate golden values: saved at once, and every record the rule checks is decided again.
  const setGate = async (gates: boolean) => {
    if (!rule) return;
    setGating(true);
    setError(null);
    const result = await graphqlMutation<{ setDQRuleGating: { rule: { id: string; gatesGolden: boolean } | null; errors: Array<{ message: string }> } }, any>(
      SET_DQ_RULE_GATING_MUTATION,
      { ruleId: rule.id, gates },
    );
    setGating(false);
    const payload = result.data?.setDQRuleGating;
    const message = result.error?.message || payload?.errors?.[0]?.message;
    if (message || !payload?.rule) {
      setError(message || 'Gating was not changed.');
      return;
    }
    setRule({ ...rule, gatesGolden: payload.rule.gatesGolden });
  };

  useEffect(() => {
    graphqlQuery<{ dqRuleWriteAccess: WriteAccess }>(DQ_RULE_WRITE_ACCESS_QUERY, undefined, 'network-only')
      .then((result) => {
        const next = result.data?.dqRuleWriteAccess || { client: false, shared: false };
        setAccess(next);
        if (!next.client && next.shared) setScope('SHARED');
      })
      .catch(() => setAccess({ client: false, shared: false }));
  }, []);

  const switchForClient = async (active: boolean) => {
    if (!rule) return;
    setSwitching(true);
    setError(null);
    const result = await graphqlMutation<{ setDQRuleForClient: { rule: Partial<DQRule> | null; errors: Array<{ message: string }> } }, any>(
      SET_DQ_RULE_FOR_CLIENT_MUTATION,
      { ruleId: rule.id, active, reason: switchReason.trim() || null },
    );
    setSwitching(false);
    const payload = result.data?.setDQRuleForClient;
    const message = result.error?.message || payload?.errors?.[0]?.message;
    if (message || !payload?.rule) {
      setError(message || 'The rule was not switched.');
      return;
    }
    setRule({ ...rule, offForClient: payload.rule.offForClient === true, offReason: payload.rule.offReason ?? null });
    setSwitchReason('');
  };

  // Make our own copy: the client's rule <CODE>_OWN, with the shared rule switched off here.
  const forkForClient = async () => {
    if (!rule) return;
    setSwitching(true);
    setError(null);
    const result = await graphqlMutation<{ forkDQRule: { rule: { ruleCode: string } | null; errors: Array<{ message: string }> } }, any>(
      FORK_DQ_RULE_MUTATION,
      { ruleId: rule.id, reason: switchReason.trim() },
    );
    setSwitching(false);
    const payload = result.data?.forkDQRule;
    const message = result.error?.message || payload?.errors?.[0]?.message;
    if (message || !payload?.rule) {
      setError(message || 'The copy was not made.');
      return;
    }
    router.push(ruleHref(payload.rule.ruleCode));
  };

  useEffect(() => {
    if (!ruleCode) return;
    let cancelled = false;
    setLoading(true);
    graphqlQuery<{ dqRules: DQRule[] }, { filter: { ruleCode: { equals: string } } }>(
      DQ_RULES_QUERY,
      { filter: { ruleCode: { equals: ruleCode } } },
      'network-only',
    )
      .then((result) => {
        if (cancelled) return;
        const rules = result.data?.dqRules || [];
        setRule(rules.find((item) => item.ruleCode === ruleCode) || null);
        if (result.error) setError(result.error.message);
      })
      .catch((err: any) => { if (!cancelled) setError(err.message || 'Could not load the rule.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ruleCode]);

  // The top bar carries the trail; the page has no second one.
  useSurfaceNav([
    { label: 'Home', href: '/' },
    ...(basePath.startsWith('/admin') ? [{ label: 'Admin' }] : [{ label: 'Data Quality', href: '/quality' }]),
    { label: basePath.startsWith('/admin') ? 'DQ Rules' : 'Rules', href: LIST_HREF },
    { label: creating ? 'New rule' : rule?.ruleName || ruleCode || 'Rule' },
  ]);

  usePublishViewContext(live ? {
    activity: creating ? 'creating' as const : 'editing' as const,
    kind: 'dq-rule',
    label: live.ruleName || live.ruleCode || 'Data quality rule',
    id: rule?.id,
    domainCode: live.domainCode || undefined,
    summary: live.ruleDescription || undefined,
    snapshot: { ...live, domainCode: live.domainCode || null, attributeCode: live.attributeCode || null },
  } : null);

  const save = async (data: DqRuleFormData) => {
    setSaving(true);
    setError(null);
    try {
      const shared = {
        ruleName: data.ruleName,
        domainCode: data.domainCode || null,
        attributeCode: data.attributeCode,
        ruleType: data.ruleType,
        severity: data.severity,
        ruleExpression: data.ruleExpression,
        ruleDescription: data.ruleDescription || null,
      };
      const result = creating
        ? await graphqlMutation<{ createDQRule: Payload }, any>(CREATE_DQ_RULE_MUTATION, { input: { ...shared, ruleCode: data.ruleCode.trim(), scope } })
        : await graphqlMutation<{ updateDQRule: Payload }, any>(UPDATE_DQ_RULE_MUTATION, { input: { ...shared, id: rule?.id, isActive: data.isActive } });
      const payload = creating ? (result.data as any)?.createDQRule : (result.data as any)?.updateDQRule;
      const message = result.error?.message || payload?.errors?.[0]?.message;
      if (message || !payload?.rule) {
        setError(message || 'The rule was not saved.');
        return;
      }
      if (creating) router.push(`${LIST_HREF}/${encodeURIComponent(payload.rule.ruleCode)}`);
      else setRule(payload.rule);
    } catch (err: any) {
      setError(err.message || 'The rule was not saved.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="view-fade">
        <div style={{ textAlign: 'center', padding: '40px 0' }}><div className="loader">Loading rule...</div></div>
      </div>
    );
  }

  if (!creating && !rule) {
    return (
      <div className="view-fade">
        <div className="page-header">
          <div>
            <div className="page-title">Rule Not Found</div>
            <div className="page-meta">{error || `No data quality rule with code "${ruleCode}" exists.`}</div>
          </div>
        </div>
      </div>
    );
  }

  // A rule the caller cannot change: read it, and switch a shared one off for this client.
  if (rule && !rule.canChange) {
    return (
      <div className="view-fade">
        <div className="page-header">
          <div>
            <div className="page-title">{rule.ruleName}</div>
            <div className="page-meta">
              <span className="mono">{rule.ruleCode}</span> · {rule.ruleType} · {rule.severity} · {rule.scope === 'SHARED' ? 'Shared by every client' : 'This client'}
              {rule.offForClient ? ' · Switched off for this client' : rule.isActive ? ' · Active' : ' · Inactive'}
            </div>
          </div>
        </div>
        <div className="dqx-readonly">
          <dl className="dqx-facts">
            <dt>Fails when</dt>
            <dd><code>{rule.ruleExpression}</code></dd>
            <dt>Checks</dt>
            <dd>{rule.domainCode ? domainLabel(rule.domainCode, typeNames) : 'Every type of record'}{rule.attributeCode ? ` · ${rule.attributeCode}` : ''}</dd>
            <dt>Gate golden values</dt>
            <dd>{rule.gatesGolden ? 'On: a source value that fails is held, and the next source wins.' : 'Off: the rule checks the golden value only.'}</dd>
            {rule.ruleDescription && (<><dt>About</dt><dd>{rule.ruleDescription}</dd></>)}
          </dl>
          <p className="dqx-note">
            {rule.scope === 'SHARED'
              ? 'This rule checks every client\u2019s records, so only a tenant admin changes it. If it does not suit this client, make your own copy, or switch it off for this client.'
              : 'You need permission to manage data quality in this client to change this rule.'}
          </p>
          {rule.ownCopyCode && (
            <p className="dqx-note">
              This client checks its records with its own copy, <Link href={ruleHref(rule.ownCopyCode)} className="mono">{rule.ownCopyCode}</Link>.
            </p>
          )}
          {rule.scope === 'SHARED' && rule.canSwitch && (
            rule.offForClient ? (
              <div className="dqx-switch">
                <div>Switched off for this client{rule.offReason ? `: ${rule.offReason}` : ''}.</div>
                <div className="dqx-actions">
                  <button type="button" className="btn" disabled={switching} onClick={() => void switchForClient(true)}>Switch it back on for this client</button>
                </div>
                {rule.canFork && (
                  <form className="dqx-switch" onSubmit={(event) => { event.preventDefault(); void forkForClient(); }}>
                    <label className="dqx-field">
                      <span>Why it does not suit this client</span>
                      <input className="text-input" value={switchReason} onChange={(event) => setSwitchReason(event.target.value)} />
                    </label>
                    <div className="dqx-actions">
                      <button type="submit" className="btn btn-primary" disabled={switching || !switchReason.trim()}>Make our own copy</button>
                    </div>
                  </form>
                )}
              </div>
            ) : (
              <form className="dqx-switch" onSubmit={(event) => { event.preventDefault(); void switchForClient(false); }}>
                <label className="dqx-field">
                  <span>Why it does not suit this client</span>
                  <input className="text-input" value={switchReason} onChange={(event) => setSwitchReason(event.target.value)} />
                </label>
                <div className="dqx-actions">
                  {rule.canFork && (
                    <button type="button" className="btn btn-primary" disabled={switching || !switchReason.trim()} onClick={() => void forkForClient()}>Make our own copy</button>
                  )}
                  <button type="submit" className="btn" disabled={switching || !switchReason.trim()}>Switch off for this client</button>
                </div>
                <p className="dqx-note">Make our own copy saves this rule as this client&rsquo;s own, ready to change, and switches the shared one off here. Switch off drops it with no replacement.</p>
              </form>
            )
          )}
          {error && <div role="alert" className="dqx-error">{error}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="view-fade">
      {creating && access && (access.client || access.shared) && (
        <fieldset className="dqx-scope">
          <legend>Who this rule checks</legend>
          {access.client && (
            <label>
              <input type="radio" name="dq-scope" checked={scope === 'CLIENT'} onChange={() => setScope('CLIENT')} />
              <span>This client&rsquo;s records only. For attributes of your own, or a tolerance that differs from the shared rules.</span>
            </label>
          )}
          {access.shared && (
            <label>
              <input type="radio" name="dq-scope" checked={scope === 'SHARED'} onChange={() => setScope('SHARED')} />
              <span>Every client&rsquo;s records (a shared rule).</span>
            </label>
          )}
        </fieldset>
      )}
      {creating && access && !access.client && !access.shared && (
        <div className="dqx-note">You need permission to manage data quality in this client to make a rule.</div>
      )}
      <DqRuleForm
        key={rule?.id || 'new'}
        initial={rule ? {
          ruleCode: rule.ruleCode,
          ruleName: rule.ruleName,
          domainCode: rule.domainCode || '',
          attributeCode: rule.attributeCode || '',
          ruleType: rule.ruleType,
          severity: rule.severity,
          ruleExpression: rule.ruleExpression,
          ruleDescription: rule.ruleDescription || '',
          isActive: rule.isActive,
        } : undefined}
        lockIdentity={!creating}
        onSubmit={save}
        onCancel={() => router.push(LIST_HREF)}
        onChange={setLive}
        submitting={saving}
        error={error}
        ribbonHeader={(
          <div>
            <div className="page-title">{creating ? 'New data quality rule' : rule!.ruleName}</div>
            <div className="page-meta">
              {creating
                ? 'Saved, then opened for review.'
                : <><span className="mono">{rule!.ruleCode}</span> · {rule!.ruleType} · {rule!.scope === 'SHARED' ? 'Shared by every client' : 'This client'} · {rule!.isActive ? 'Active' : 'Inactive'}</>}
            </div>
            {rule?.forkedFromCode && (
              <div className={rule.sharedChangedSinceFork ? 'dqx-note dqx-warn' : 'page-meta'}>
                Copied from the shared rule <Link href={ruleHref(rule.forkedFromCode)} className="mono">{rule.forkedFromCode}</Link>
                {rule.sharedChangedSinceFork
                  ? '. The shared rule has changed since this copy was made, and this copy does not follow it. Open the shared rule to compare.'
                  : '. This copy does not follow later changes to it.'}
              </div>
            )}
          </div>
        )}
      />
      {rule && (
        <section className="dqx-switch">
          <h4>Gate golden values</h4>
          <label className="dqx-field">
            <span>
              <input
                type="checkbox"
                checked={rule.gatesGolden}
                disabled={gating || !rule.attributeCode}
                onChange={(event) => void setGate(event.target.checked)}
              />
              {' '}Hold a source value that fails this rule, and take the next source instead
            </span>
          </label>
          <p className="dqx-note">
            {rule.attributeCode
              ? `Each source value of ${rule.attributeCode} is checked as the golden-source order reaches it. A value that fails does not become golden; the next source wins, and the held value is listed under Data quality, Quality, Gated for review. A manual value is never held. Changing this decides every record the rule checks again.`
              : 'Choose the attribute this rule checks, and save, to let it gate golden values.'}
          </p>
          {gating && <p className="dqx-note">Deciding the records again…</p>}
        </section>
      )}
    </div>
  );
}

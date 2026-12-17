'use client';

/**
 * The control around a certification: the client's rule (a second person certifies; the step after
 * needs a certification), who saved the last change, and every saved version with what it changed.
 * docs/CERTIFICATION.md, "Rules and saved versions".
 *
 *   const control = useCertificationControl({ processCode, subjectEntityId });
 *   <CertificationControlBar control={control} versions={scope.versions} proceedLabel="confirming the allocation" />
 *
 * Call control.refresh() after a save, a certification or a reopen.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { type Certification, type CertificationSubject } from '@/lib/certification';
import {
  CERTIFICATION_CONTROL_QUERY as CONTROL_QUERY, SET_CERTIFICATION_RULE_MUTATION as SET_RULE,
  certifyHeldBy, instant, ruleSummary, savedVersions, shown,
  type CertificationChange, type CertificationRule,
} from '@/lib/certification-control';

export { certifyHeldBy, ruleSummary, savedVersions };
export type { CertificationChange, CertificationRule };

export interface CertificationControl {
  rule: CertificationRule | null;
  changes: CertificationChange[];
  error: string | null;
  /** Why the caller cannot certify now under the rule, or null. */
  certifyHeld: string | null;
  refresh: () => Promise<void>;
  setRule: (next: { secondPerson: boolean; requiredToProceed: boolean }) => Promise<void>;
}

export function useCertificationControl(subject: CertificationSubject): CertificationControl {
  const { processCode, subjectEntityId } = subject;
  const [rule, setRuleState] = useState<CertificationRule | null>(null);
  const [changes, setChanges] = useState<CertificationChange[]>([]);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    if (!subjectEntityId) { setRuleState(null); setChanges([]); return; }
    const result = await graphqlQuery<{ certificationRule: CertificationRule; certificationChanges: CertificationChange[] }>(
      CONTROL_QUERY, { processCode, subjectEntityId }, 'network-only',
    );
    if (mine !== turn.current) return;
    if (result.error || !result.data) { setError(result.error?.message || 'Could not read the certification rule'); return; }
    setError(null);
    setRuleState(result.data.certificationRule);
    setChanges(result.data.certificationChanges || []);
  }, [processCode, subjectEntityId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const setRule = useCallback<CertificationControl['setRule']>(async (next) => {
    if (!subjectEntityId) return;
    const result = await graphqlMutation<{ setCertificationRule: CertificationRule }>(SET_RULE, { processCode, subjectEntityId, ...next });
    if (result.error || !result.data?.setCertificationRule) throw new Error(result.error?.message || 'The rule was not saved');
    setRuleState(result.data.setCertificationRule);
  }, [processCode, subjectEntityId]);

  return { rule, changes, error, certifyHeld: certifyHeldBy(rule), refresh, setRule };
}

/**
 * The rule in words, with two folds beneath: Certification rules (the two choices, for people who
 * may set them) and Saved versions (every save, what it changed, and which were certified).
 */
export function CertificationControlBar({
  control,
  versions,
  proceedLabel,
}: {
  control: CertificationControl;
  versions: Certification[];
  /** What the step after is, in words that finish "before …": "confirming the allocation". */
  proceedLabel: string;
}) {
  const { rule, changes } = control;
  const [second, setSecond] = useState(false);
  const [required, setRequired] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    setSecond(Boolean(rule?.secondPerson));
    setRequired(Boolean(rule?.requiredToProceed));
  }, [rule?.secondPerson, rule?.requiredToProceed]);

  if (control.error) return <div className="cert-control cert-warn"><strong>Certification rule not read.</strong> <span>{control.error}</span></div>;
  if (!rule) return null;
  const saved = savedVersions(changes, versions);
  const dirty = second !== rule.secondPerson || required !== rule.requiredToProceed;

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await control.setRule({ secondPerson: second, requiredToProceed: required });
      setMessage('Rule saved.');
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'The rule was not saved');
    }
    setSaving(false);
  };

  return (
    <div className="cert-control" role="group" aria-label="Certification control">
      <p className="cert-control-line">{ruleSummary(rule, proceedLabel)}</p>
      <details className="cert-history">
        <summary>Certification rules</summary>
        <div className="cert-rules">
          <label title={rule.canSet ? undefined : 'Changing the rules needs the right to manage compliance'}>
            <input type="checkbox" checked={second} disabled={!rule.canSet || saving} onChange={(event) => setSecond(event.target.checked)} />
            <span>A second person must certify <small>The person who saved the last change cannot certify it.</small></span>
          </label>
          <label title={rule.canSet ? undefined : 'Changing the rules needs the right to manage compliance'}>
            <input type="checkbox" checked={required} disabled={!rule.canSet || saving} onChange={(event) => setRequired(event.target.checked)} />
            <span>Certify before {proceedLabel} <small>Without a certification in force it is refused.</small></span>
          </label>
          <div className="cert-rules-foot">
            <button type="button" className="btn btn-sm btn-primary" disabled={!rule.canSet || saving || !dirty} onClick={() => { void save(); }}>{saving ? 'Saving…' : 'Save rules'}</button>
            <small>
              {message
                || (rule.setAt ? `Set ${instant(rule.setAt)}${rule.setBy ? ` by ${rule.setBy}` : ''}. ` : 'Never set: both are off. ')}
              {!message && 'The rules apply to every record of this kind in the client.'}
            </small>
          </div>
        </div>
      </details>
      <details className="cert-history">
        <summary>Saved versions</summary>
        {saved.length === 0 ? (
          <p className="cert-ok">No version has been saved since versions were first kept.</p>
        ) : (
          <ol reversed>
            {saved.map((item) => (
              <li key={item.id}>
                <strong>Saved version {item.number}</strong> · {instant(item.changedAt)}{item.changedBy ? ` by ${item.changedBy}` : ''}
                {item.certifiedAs != null && <span className="cert-tag">Certified as version {item.certifiedAs}</span>}
                {item.first
                  ? <small>The first version kept.</small>
                  : item.moved.length === 0
                    ? <small>No key figure changed from saved version {item.number - 1}.</small>
                    : (
                      <small>
                        {item.moved.slice(0, 12).map((move) => `${move.label}: ${shown(move.before)} to ${shown(move.after)}`).join('; ')}
                        {item.moved.length > 12 ? `; and ${item.moved.length - 12} more` : ''}
                      </small>
                    )}
              </li>
            ))}
          </ol>
        )}
      </details>
    </div>
  );
}

'use client';

/**
 * New template: a name, a code, the type of record it is for, and what it starts
 * from (a blank document or deck, or a copy of a shipped example). The template is
 * the client's own; it opens on the Design tab.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { graphqlMutation, graphqlQuery } from '@/lib/graphql';
import { CREATE_TEMPLATE_MUTATION, DOMAIN_TYPES_QUERY, type ReportTemplateRow } from '@/lib/report-builder';
import { REPORT_STARTERS } from '@tapestrai/graphql/src/lib/report-engine/starters';

const toCode = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'R_$1')
    .slice(0, 48);

export function NewTemplateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (t: ReportTemplateRow) => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [start, setStart] = useState(REPORT_STARTERS[1].key);
  const [domain, setDomain] = useState('');
  const [domains, setDomains] = useState<Array<{ domainCode: string; domainName: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = REPORT_STARTERS.find((s) => s.key === start)!;

  useEffect(() => {
    void graphqlQuery<{ domainTypes: Array<{ domainCode: string; domainName: string; isActive: boolean }> }>(DOMAIN_TYPES_QUERY, {}).then((r) => {
      const list = (r.data?.domainTypes ?? []).filter((d) => d.isActive).sort((a, b) => a.domainName.localeCompare(b.domainName));
      setDomains(list);
      setDomain((d) => d || list.find((x) => x.domainCode === 'DEAL')?.domainCode || list[0]?.domainCode || '');
    });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const create = async () => {
    setBusy(true);
    setProblem(null);
    const r = await graphqlMutation<{ createReportTemplate: { template: ReportTemplateRow | null; errors: Array<{ message: string }> } }>(CREATE_TEMPLATE_MUTATION, {
      input: { name: name.trim(), code, domainCode: chosen.domainCode ?? domain, starter: start },
    });
    setBusy(false);
    const out = r.data?.createReportTemplate;
    if (r.error || !out?.template) {
      setProblem(r.error?.message ?? out?.errors.map((e) => e.message).join(' ') ?? 'The template could not be made.');
      return;
    }
    onCreated(out.template);
  };

  return createPortal(
    <div className="rd-modal-back" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rd-modal rpt-new" role="dialog" aria-modal="true" aria-label="New report template">
        <div className="rd-modal-head">
          <h3>New report template</h3>
          <button type="button" className="rd-icon" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <fieldset className="rpt-starters">
          <legend className="rd-label">Start from</legend>
          {REPORT_STARTERS.map((s) => (
            <label key={s.key} className={`rpt-starter${start === s.key ? ' on' : ''}`}>
              <input type="radio" name="starter" value={s.key} checked={start === s.key} onChange={() => setStart(s.key)} />
              <span>
                <strong>{s.label}</strong>
                <small>
                  {s.canvas === 'deck' ? 'Deck · PowerPoint and PDF' : s.canvas === 'workbook' ? 'Workbook · Excel and PDF' : 'Document · PDF'}
                  {s.domainCode ? ` · for each ${s.domainCode.toLowerCase().replace(/_/g, ' ')}` : ''}
                </small>
                <small>{s.hint}</small>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="rd-field">
          <span className="rd-label">Name</span>
          <input
            value={name}
            autoFocus
            onChange={(e) => {
              setName(e.target.value);
              if (!codeTouched) setCode(toCode(e.target.value));
            }}
            placeholder="Quarterly portfolio review"
          />
        </label>
        <label className="rd-field">
          <span className="rd-label">Code</span>
          <input value={code} onChange={(e) => (setCode(e.target.value.toUpperCase()), setCodeTouched(true))} placeholder="QUARTERLY_PORTFOLIO_REVIEW" />
          <span className="rd-hint">Capital letters, digits and _. Runs and the assistant name the template by it.</span>
        </label>
        <label className="rd-field">
          <span className="rd-label">For each</span>
          {chosen.domainCode ? (
            <span className="rd-static">{domains.find((d) => d.domainCode === chosen.domainCode)?.domainName ?? chosen.domainCode}, as the example is</span>
          ) : (
            <select value={domain} onChange={(e) => setDomain(e.target.value)}>
              {domains.map((d) => (
                <option key={d.domainCode} value={d.domainCode}>
                  {d.domainName}
                </option>
              ))}
            </select>
          )}
        </label>
        {problem ? <p className="rd-problem">{problem}</p> : null}
        <div className="rd-modal-foot">
          <span className="rd-spacer" />
          <button type="button" className="btn btn-primary" disabled={busy || !name.trim() || !/^[A-Z][A-Z0-9_]*$/.test(code)} onClick={create}>
            {busy ? 'Making it…' : 'Make the template'}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

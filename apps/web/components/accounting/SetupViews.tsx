'use client';

import { useState } from 'react';
import { setAccountingPolicy, today, type SetupTabs } from '@/lib/accounting';
import { SETUP_TAB_INFO, SETUP_TAB_KEYS, type SetupTabKey } from '@tapestrai/graphql/src/lib/accounting/setup-tabs';
import { Section, Tabs, Text } from './PositionViews';

/**
 * The Setup item of the Accounting page (docs/INVESTMENT_ACCOUNTING.md, "The ledger views"): the chart
 * of accounts, the posting rules and the policies each basis runs on, with the form that sets a policy.
 * What each tab says is built in packages/graphql/src/lib/accounting/setup-tabs.ts.
 */

const CHART = 'From the chart of accounts the books post to (accounting.accounts).';

export function SetupPanel({ tabs, tab, onTab, onChanged }: { tabs: SetupTabs; tab: SetupTabKey; onTab: (key: SetupTabKey) => void; onChanged: () => Promise<void> }) {
  return (
    <>
      <Tabs keys={SETUP_TAB_KEYS} labels={SETUP_TAB_INFO} tab={tab} onTab={onTab} />
      <div hidden={tab !== 'accounts'}><AccountsTab tabs={tabs} /></div>
      <div hidden={tab !== 'rules'}><RulesTab tabs={tabs} /></div>
      <div hidden={tab !== 'policies'}><PoliciesTab tabs={tabs} onChanged={onChanged} /></div>
    </>
  );
}

function AccountsTab({ tabs }: { tabs: SetupTabs }) {
  const data = tabs.accounts.data!;
  return (
    <div className="acct-tab">
      <Section title={`Chart of accounts (${data.counts.accounts} accounts under ${data.counts.headings} headings)`}>
        <div className="acct-tablewrap">
          <table className="acct-table acct-tb">
            <thead><tr><th>Account</th><th>Type</th><th>Reports on</th><th>Statement line</th><th>Kept</th><th>Roles posted here</th></tr></thead>
            <tbody>
              {data.accounts.map((row) => (
                <tr key={row.account} className={row.heading ? `acct-tb-heading acct-tb-level-${Math.min(row.level, 2)}` : undefined}>
                  <td style={{ paddingLeft: `${8 + row.level * 16}px` }}><Text name={`Account ${row.account}`} value={`${row.account} ${row.name}`} formula={CHART} /></td>
                  <td>{row.type}</td>
                  <td>{row.statement || '—'}</td>
                  <td>{row.heading || !data.counts.chartLines ? '' : row.statementLine ? <Text name={`Statement line, account ${row.account}`} value={row.statementLine} formula="The NAV chart line this account adds into on Accounting > Statements: the same lines the NAV statement uses." /> : <span className="acct-neg"><Text name={`Statement line, account ${row.account}`} value="On no line" formula="This account reports on no NAV chart line, so Accounting > Statements lists it apart, outside the totals." /></span>}</td>
                  <td>{row.heading ? 'Heading' : row.control ? 'By position (control)' : 'In total'}</td>
                  <td>{row.roles.length ? row.roles.join('; ') : row.heading ? '' : 'None'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.counts.onNoStatementLine > 0 && <p className="resp-note resp-error">{data.counts.onNoStatementLine === 1 ? 'One account reports' : `${data.counts.onNoStatementLine} accounts report`} on no statement line. Accounting &gt; Statements lists {data.counts.onNoStatementLine === 1 ? 'it' : 'them'} apart, outside the totals.</p>}
        {data.rolesNotMapped.length > 0 && <p className="resp-note resp-error">Roles with no account on any basis: {data.rolesNotMapped.join(', ')}. An event that posts to one is left unposted and flagged.</p>}
      </Section>
    </div>
  );
}

function RulesTab({ tabs }: { tabs: SetupTabs }) {
  const data = tabs.rules.data!;
  const [basis, setBasis] = useState(data.bases.includes('GAAP') ? 'GAAP' : data.bases[0] || '');
  return (
    <div className="acct-tab">
      <Section title={`Posting rules on the ${basis} basis`}>
        <div className="acct-controls">
          <label className="sup-field">
            <span>Basis</span>
            <select className="text-input" value={basis} onChange={(event) => setBasis(event.target.value)}>
              {data.bases.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Event</th><th>Line</th><th>Side</th><th>Role</th><th>Account</th><th>Amount</th><th>Cause</th></tr></thead>
            <tbody>
              {data.eventTypes.flatMap((type) => {
                const lines = type.byBasis.find((row) => row.basis === basis)?.lines || [];
                return [
                  <tr key={type.eventType} className="acct-tb-heading acct-tb-level-1">
                    <td colSpan={7}>{type.label}<small className="acct-sub">{type.eventType}{type.cashFlowTypes.length ? `, from cash flows ${type.cashFlowTypes.join(', ')}` : ''}</small></td>
                  </tr>,
                  ...(lines.length ? lines.map((line) => (
                    <tr key={`${type.eventType}:${line.line}`}>
                      <td></td>
                      <td><Text name={`${type.label}, line`} value={line.line} formula={`The line's place in the ${type.eventType} rule on the ${basis} basis (accounting.posting_rules).`} /></td>
                      <td>{line.side}</td>
                      <td>{line.role}</td>
                      <td>{line.account ? <Text name={`Account for ${line.role}`} value={`${line.account} ${line.accountName}`} formula={`The account map sends the ${line.role} role to this account on the ${basis} basis.`} /> : <strong className="acct-neg">No account mapped</strong>}</td>
                      <td>{line.amount}</td>
                      <td>{line.cause}</td>
                    </tr>
                  )) : [<tr key={`${type.eventType}:none`}><td></td><td colSpan={6} className="resp-note">Not posted on this basis.</td></tr>]),
                ];
              })}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

function PoliciesTab({ tabs, onChanged }: { tabs: SetupTabs; onChanged: () => Promise<void> }) {
  const data = tabs.policies.data!;
  return (
    <div className="acct-tab">
      <Section title="In force for the client">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Basis</th><th>Policy</th><th>Choice</th><th>Set for</th><th>From</th></tr></thead>
            <tbody>
              {data.byBasis.filter((basis) => basis.kept).flatMap((basis) => basis.inForce.map((row) => (
                <tr key={`${basis.basis}:${row.key}`} className={row.applies ? undefined : 'acct-closed'}>
                  <td>{basis.basis}</td>
                  <td>{row.policy}</td>
                  <td>{row.applies ? <strong><Text name={`${row.policy}, ${basis.basis}`} value={row.choice} formula={`${row.description} ${row.setFor === 'Default' ? 'No policy is set, so the default applies.' : 'Set for the client.'}`} /></strong> : 'Not used on this basis'}</td>
                  <td>{row.setFor}</td>
                  <td>{row.from && row.from > '1900-01-01' ? row.from : '—'}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      </Section>
      {data.canManage && (
        <Section title="Set a policy">
          <PolicyForm tabs={tabs} onSaved={onChanged} />
        </Section>
      )}
      <Section title={`Settings (${data.settings.length})`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Basis</th><th>Policy</th><th>Choice</th><th>Set for</th><th>From</th><th>Set</th></tr></thead>
            <tbody>
              {data.settings.length === 0 && <tr><td colSpan={6} className="resp-note">No policy is set: every basis uses the defaults.</td></tr>}
              {data.settings.map((row, index) => (
                <tr key={index}>
                  <td>{row.basis}</td><td>{row.policy}</td>
                  <td><Text name={row.policy} value={row.choice} formula="A policy row set on this page or by the setup (accounting.policies)." /></td>
                  <td>{row.setFor === 'Position' ? `Position ${row.position}` : row.setFor === 'Book' ? `Book ${row.book}` : row.setFor}</td>
                  <td>{row.from > '1900-01-01' ? row.from : 'Always'}</td>
                  <td>{row.setAt ? new Date(row.setAt).toLocaleString() : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="Methods">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Policy</th><th>Choice</th><th>What it does</th></tr></thead>
            <tbody>
              {data.choices.flatMap((policy) => policy.choices.map((choice, index) => (
                <tr key={`${policy.key}:${choice.value}`} className={index === 0 ? 'acct-entry-start' : undefined}>
                  <td>{index === 0 ? <>{policy.policy}<small className="acct-sub">Default: {policy.default}</small></> : ''}</td>
                  <td>{choice.label}</td>
                  <td>{choice.description}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  );
}

function PolicyForm({ tabs, onSaved }: { tabs: SetupTabs; onSaved: () => Promise<void> }) {
  const data = tabs.policies.data!;
  const bases = data.byBasis.filter((basis) => basis.kept);
  const [basis, setBasis] = useState(bases.find((row) => row.basis === 'GAAP')?.basis || bases[0]?.basis || '');
  const [key, setKey] = useState(data.choices[0]?.key || '');
  const policy = data.choices.find((row) => row.key === key);
  const [value, setValue] = useState(policy?.choices[0]?.value || '');
  const [bookId, setBookId] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const chosen = policy?.choices.find((row) => row.value === value);
  const applies = bases.find((row) => row.basis === basis)?.inForce.find((row) => row.key === key)?.applies ?? true;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const result = await setAccountingPolicy({ basis, key, value, bookId: bookId || null, validFrom: validFrom || null });
    setBusy(false);
    setMessage(result.error || `Saved. ${bookId ? 'The book takes it' : 'Each book takes it'} at its next run; run the books to restate open days.`);
    if (!result.error) await onSaved();
  }

  return (
    <form className="acct-form" onSubmit={(event) => void save(event)}>
      <label className="sup-field">
        <span>Basis</span>
        <select className="text-input" value={basis} onChange={(event) => setBasis(event.target.value)}>
          {bases.map((row) => <option key={row.basis} value={row.basis}>{row.label}</option>)}
        </select>
      </label>
      <label className="sup-field">
        <span>Policy</span>
        <select className="text-input" value={key} onChange={(event) => { const next = data.choices.find((row) => row.key === event.target.value); setKey(event.target.value); setValue(next?.choices[0]?.value || ''); }}>
          {data.choices.map((row) => <option key={row.key} value={row.key}>{row.policy}</option>)}
        </select>
      </label>
      <label className="sup-field">
        <span>Choice</span>
        <select className="text-input" value={value} onChange={(event) => setValue(event.target.value)}>
          {(policy?.choices || []).map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}
        </select>
      </label>
      <label className="sup-field">
        <span>Applies to</span>
        <select className="text-input" value={bookId} onChange={(event) => setBookId(event.target.value)}>
          <option value="">Every book</option>
          {data.books.map((book) => <option key={book.bookId} value={book.bookId}>{book.bookName}</option>)}
        </select>
      </label>
      <label className="sup-field">
        <span>From</span>
        <input className="text-input" type="date" value={validFrom} max={today()} onChange={(event) => setValidFrom(event.target.value)} />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy || !basis || !key || !value || !applies}>Save policy</button>
      <p className="resp-note acct-wide">{applies ? chosen?.description : 'This policy is not used on this basis.'} {validFrom ? '' : 'With no From day it applies from the start of the books.'}</p>
      {message && <p className="resp-note acct-wide" role="status">{message}</p>}
    </form>
  );
}

'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import { usePublishTabs } from '@/lib/view-context';
import { Derived, DerivationLayer } from '@/components/detail/DerivedValue';
import {
  SECURITY_CAPACITY_QUERY, IMPACT_LABEL, capacityTabData, capacityTone, capacityWords, fundCapacityHow, lineHow, money, reading, seconds, summarize,
  type CapacityFund, type CapacityReport, type Derivation,
} from '@/lib/api-tester';

const SEARCH_QUERY = `query($query: String!, $limit: Int) { searchEntities(query: $query, limit: $limit) { id entityCode entityName domainCode } }`;

interface SecurityHit { id: string; entityCode: string; entityName: string; domainCode: string }

const TONE_CLASS = { ok: 'ok', warn: 'bind', bad: 'breach', mute: 'na' } as const;

const TABS = {
  capacity: {
    label: 'Capacity',
    purpose: 'Calls securityCapacity for one security: the security found, every fund, each fund\'s capacity and the compliance rules the buy would worsen with their headroom.',
    howToRead: 'Capacity is the most par of the security a fund can add before a scored rule crosses its limit (hard unless the request says SOFT). Uncapped means no scored rule limits the buy; Blocked means a rule allows none. Headroom is in the rule\'s own unit (a share, an amount or a count): limit minus the reading for a maximum, reading minus the limit for a minimum. Funds with no scored rules are not run.',
  },
  json: {
    label: 'JSON',
    purpose: 'The exact GraphQL query, variables and raw JSON response of the last test run, to copy or compare.',
    howToRead: 'The response is what the API returned, unformatted. Figures in it are the same ones the Capacity tab shows.',
  },
} as const;

type TabKey = keyof typeof TABS;

export function ApiTester() {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  // The open tab is in the URL (?tab=json), so a reload or a shared link opens it.
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const asked = searchParams.get('tab');
  const [tab, setOpenTab] = useState<TabKey>(asked && asked in TABS ? (asked as TabKey) : 'capacity');
  const setTab = useCallback((next: TabKey) => {
    setOpenTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'capacity') params.delete('tab'); else params.set('tab', next);
    const text = params.toString();
    // History API, not router.replace: Next keeps useSearchParams in sync without re-rendering the page on the server.
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);
  const [security, setSecurity] = useState('');
  const [limitKind, setLimitKind] = useState<'HARD' | 'SOFT'>('HARD');
  const [hits, setHits] = useState<SecurityHit[]>([]);
  const [showHits, setShowHits] = useState(false);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<CapacityReport | null>(null);
  const [transportError, setTransportError] = useState<string | null>(null);
  const [sent, setSent] = useState<Record<string, unknown> | null>(null);
  const [raw, setRaw] = useState<unknown>(null);

  // Securities as the user types. A short wait keeps one request per pause.
  useEffect(() => {
    const text = security.trim();
    setHits([]);
    if (text.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void graphqlQuery<{ searchEntities: SecurityHit[] }, { query: string; limit: number }>(SEARCH_QUERY, { query: text, limit: 40 }, 'network-only', controller.signal)
        .then((result) => {
          if (!result.aborted) setHits((result.data?.searchEntities || []).filter((hit) => hit.domainCode === 'SECURITY').slice(0, 10));
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [security]);

  const run = async (target = security) => {
    const text = target.trim();
    if (!text) return;
    const variables = { security: text, asOfDate, knowledgeDate, limitKind };
    setSecurity(text);
    setShowHits(false);
    setRunning(true);
    setTransportError(null);
    setSent(variables);
    const result = await graphqlQuery<{ securityCapacity: CapacityReport }, typeof variables>(SECURITY_CAPACITY_QUERY, variables, 'network-only');
    setRunning(false);
    setRaw(result.error ? { error: String(result.error?.message || result.error) } : result.data);
    if (result.error || !result.data) {
      setReport(null);
      setTransportError(String(result.error?.message || result.error || 'No response'));
      return;
    }
    setReport(result.data.securityCapacity);
  };

  const request = { security: sent ? String(sent.security) : security, asOfDate, knowledgeDate, limitKind };
  const responseText = useMemo(() => (raw == null ? '' : JSON.stringify(raw, null, 2)), [raw]);
  usePublishTabs({
    capacity: { ...TABS.capacity, data: capacityTabData(request, report) },
    json: {
      ...TABS.json,
      data: !sent || running ? null : {
        variables: sent,
        status: transportError ? `Failed: ${transportError}` : report?.errors.length ? `Returned errors: ${report.errors.map((error) => error.message).join('; ')}` : 'OK',
        size: kilobytes(responseText.length),
        elapsed: report ? seconds(report.elapsedMs) : null,
      },
    },
  });

  return (
    <DerivationLayer>
      <div className="da view-fade x-api">
        <div className="da-stick">
          <header className="da-ribbon">
            <div className="da-title">
              <span className="da-chip">Admin</span>
              <h1>API tester</h1>
              <p>Run a platform API with the dates you have set, and read what it returns.</p>
            </div>
            <div className="da-facts">
              <div className="da-fact"><span>As Of</span><strong>{asOfDate}</strong></div>
              <div className="da-fact"><span>Knowledge</span><strong>{knowledgeDate}</strong></div>
            </div>
          </header>
          <div className="da-tabs" role="tablist">
            {(Object.keys(TABS) as TabKey[]).map((key) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>
                {TABS[key].label}
              </button>
            ))}
          </div>
        </div>

        <div hidden={tab !== 'capacity'}>
          <section className="da-sec">
            <div className="da-sechead">
              <h2>Security capacity</h2>
              <p>securityCapacity: one investmentCapacity call per fund, on the rules compliance.deal_score_plans scores it on.</p>
            </div>
            <form
              className="x-api-form"
              onSubmit={(event) => {
                event.preventDefault();
                void run();
              }}
            >
              <label className="x-api-field x-api-wide">
                <span>Security</span>
                <input
                  className="text-input"
                  value={security}
                  placeholder="Code, name or id"
                  onChange={(event) => { setSecurity(event.target.value); setShowHits(true); }}
                  onFocus={() => setShowHits(true)}
                  onBlur={() => window.setTimeout(() => setShowHits(false), 150)}
                  aria-label="Security"
                />
                {showHits && hits.length > 0 && (
                  <ul className="x-api-hits" role="listbox">
                    {hits.map((hit) => (
                      <li key={hit.id}>
                        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => void run(hit.entityCode)}>
                          <b>{hit.entityName}</b> <span>{hit.entityCode}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </label>
              <label className="x-api-field">
                <span>Limit</span>
                <select className="text-input" value={limitKind} onChange={(event) => setLimitKind(event.target.value as 'HARD' | 'SOFT')} aria-label="Limit">
                  <option value="HARD">Hard</option>
                  <option value="SOFT">Soft</option>
                </select>
              </label>
              <button type="submit" className="btn btn-primary" disabled={running || !security.trim()}>{running ? 'Running…' : 'Run'}</button>
            </form>
          </section>

          {transportError && <p className="x-api-error">The request failed: {transportError}</p>}
          {running && <p className="da-note">Running capacity for every scored fund. This takes a few seconds per fund.</p>}
          {report && !running && <CapacityResult report={report} onPick={(code) => void run(code)} />}
        </div>

        <div hidden={tab !== 'json'}>
          {running ? (
            <p className="da-note">Running. The response shows here when it returns.</p>
          ) : sent ? (
            <RawExchange variables={sent} responseText={responseText} report={report} failed={transportError} />
          ) : (
            <p className="da-note">Nothing run yet. Run a test on the Capacity tab and its request and response show here.</p>
          )}
        </div>
      </div>
    </DerivationLayer>
  );
}

function CapacityResult({ report, onPick }: { report: CapacityReport; onPick: (code: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showUnscored, setShowUnscored] = useState(false);
  const summary = useMemo(() => summarize(report), [report]);
  const scored = report.funds.filter((fund) => fund.scored);
  // Against the hard limit every fund is read in one batched call, so there is no time per fund.
  const perFund = report.method === 'PER_FUND';
  const unscored = report.funds.filter((fund) => !fund.scored);
  const toggle = (id: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const count = (name: string, value: number, how: string) => (
    <Derived name={name} how={(): Derivation => ({ title: name, value: String(value), formula: how })}>{value}</Derived>
  );

  return (
    <>
      {report.errors.map((error, index) => <p key={index} className="x-api-error">{error.message}</p>)}

      {report.security && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Security found</h2></div>
          <div className="x-api-found">
            <div><span>Name</span><b>{report.security.entityName}</b></div>
            <div><span>Code</span><b>{report.security.entityCode}</b></div>
            <div><span>Type</span><b>{report.security.domainCode}</b></div>
            <div><span>Id</span><code>{report.security.id}</code></div>
          </div>
          {report.otherMatches.length > 0 && (
            <p className="x-api-others">
              Also matched:{' '}
              {report.otherMatches.slice(0, 8).map((row) => (
                <button key={row.id} type="button" className="x-api-link" onClick={() => onPick(row.entityCode)}>{row.entityCode}</button>
              ))}
              {report.otherMatches.length > 8 ? ` and ${report.otherMatches.length - 8} more` : ''}
            </p>
          )}
        </section>
      )}

      {report.security && (
        <section className="da-sec">
          <div className="da-sechead">
            <h2>Capacity by fund</h2>
            <p>
              {count('Funds', summary.fundCount, 'Active funds you can see, benchmark records left out.')} funds,{' '}
              {count('Funds scored', summary.scoredCount, 'Funds with at least one rule scored for them by compliance.deal_score_plans at the As Of date.')} scored,{' '}
              {count('Funds capped', summary.cappedCount, 'Scored funds with a positive capacity: some rule limits the buy.')} capped,{' '}
              {count('Funds blocked', summary.blockedCount, 'Scored funds whose capacity is zero: a rule allows none of this security.')} blocked
              {summary.failedCount > 0 && <>, {count('Funds failed', summary.failedCount, 'Scored funds whose capacity call returned an error.')} failed</>}.
              {' '}{perFund ? 'Each fund run on its own (soft limit).' : 'Every fund read together, as the deal page reads it.'}
              {' '}Took <Derived name="Elapsed" how={() => ({ title: 'Elapsed', value: seconds(report.elapsedMs), formula: 'Time the server took to answer the whole request, every fund included.' })}>{seconds(report.elapsedMs)}</Derived>.
            </p>
          </div>
          {!scored.length ? (
            <p className="da-note">No rule is scored for any fund at {report.asOfDate}, so no capacity was run.</p>
          ) : (
            <div className="da-gridwrap">
              <table className="da-grid x-api-grid">
                <thead>
                  <tr>
                    <th>Fund</th>
                    <th className="num">Capacity</th>
                    <th>Binding rule</th>
                    <th className="num">Rules scored</th>
                    <th className="num">Rules impacted</th>
                    {perFund && <th className="num">Time</th>}
                  </tr>
                </thead>
                <tbody>
                  {scored.map((fund) => (
                    <FundRows key={fund.fundId} fund={fund} report={report} child={Boolean(fund.parentFundId && scored.some((other) => other.fundId === fund.parentFundId))} open={open.has(fund.fundId)} onToggle={() => toggle(fund.fundId)} perFund={perFund} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {unscored.length > 0 && (
            <div className="x-api-unscored">
              <button type="button" className="x-api-link" onClick={() => setShowUnscored(!showUnscored)} aria-expanded={showUnscored}>
                {showUnscored ? 'Hide' : 'Show'} the {unscored.length} funds no rule is scored for
              </button>
              {showUnscored && <p>{unscored.map((fund) => fund.fundName).join(', ')}</p>}
            </div>
          )}
        </section>
      )}
    </>
  );
}

function FundRows({ fund, report, child, open, onToggle, perFund }: { fund: CapacityFund; report: CapacityReport; child: boolean; open: boolean; onToggle: () => void; perFund: boolean }) {
  const columns = perFund ? 6 : 5;
  const binding = fund.lines.find((line) => line.binding);
  const rulesHow = (): Derivation => ({
    title: `${fund.fundName}: rules scored`,
    value: String(fund.ruleCodes.length),
    formula: 'The rules compliance.deal_score_plans scores this fund on at the As Of date: each has a limit assigned to the fund that applies.',
    rows: fund.ruleCodes.slice(0, 14).map((code) => ({ label: code, value: fund.lines.some((line) => line.ruleCode === code) ? 'impacted' : 'not moved' })),
    more: Math.max(0, fund.ruleCodes.length - 14),
  });
  const impactedHow = (): Derivation => ({
    title: `${fund.fundName}: rules impacted`,
    value: String(fund.lines.length),
    formula: report.method === 'BATCHED'
      ? 'Rule and group lines the buy moves toward its hard limit (worsens) or that allow none of it (blocks). Rules the buy leaves alone or improves are not listed.'
      : 'Rule and group lines the buy moves, as investmentCapacity returns them: toward a limit (worsens), against it (blocks) or away from it (improves). Rules the buy does not move are not listed.',
    rows: fund.lines.slice(0, 14).map((line) => ({ label: line.ruleName, sub: line.groupByValue || undefined, value: IMPACT_LABEL[line.impact] || line.impact })),
    more: Math.max(0, fund.lines.length - 14),
  });
  return (
    <>
      <tr className={`${child ? 'sub' : 'par'} x-api-fundrow${open ? ' sel' : ''}`}>
        <td>
          <button type="button" className="x-api-twist" aria-expanded={open} onClick={onToggle} disabled={!fund.lines.length && !fund.errors.length}>
            <span aria-hidden="true">{fund.lines.length || fund.errors.length ? (open ? '▾' : '▸') : '·'}</span>
            <span className="x-api-fundname">{fund.fundName}</span>
          </button>
          <small>{fund.fundCode}</small>
        </td>
        <td className="num">
          <span className={`da-st ${TONE_CLASS[capacityTone(fund)]}`}>
            <Derived name="Capacity" how={() => fundCapacityHow(fund, report)}>{capacityWords(fund)}</Derived>
          </span>
        </td>
        <td>{fund.errors.length ? fund.errors[0].message : binding ? <>{binding.ruleName}{binding.groupByValue ? <small>{binding.groupByValue}</small> : null}</> : fund.bindingRuleCode || '—'}</td>
        <td className="num"><Derived name="Rules scored" how={rulesHow}>{fund.ruleCodes.length}</Derived></td>
        <td className="num"><Derived name="Rules impacted" how={impactedHow}>{fund.lines.length}</Derived></td>
        {perFund && <td className="num"><Derived name="Time" how={() => ({ title: `${fund.fundName}: time`, value: seconds(fund.elapsedMs ?? 0), formula: 'Time this fund\'s investmentCapacity call took on the server.' })}>{seconds(fund.elapsedMs ?? 0)}</Derived></td>}
      </tr>
      {open && fund.errors.map((error, index) => (
        <tr key={`e${index}`} className="x-api-linerow"><td colSpan={columns} className="x-api-error">{error.message}</td></tr>
      ))}
      {open && fund.lines.length > 0 && (
        <tr className="x-api-linerow">
          <td colSpan={columns}>
            <table className="x-api-lines">
              <thead>
                <tr>
                  <th>Rule</th><th>Group</th><th>Effect</th>
                  <th className="num">Now</th><th className="num">Limit</th><th className="num">Headroom</th><th className="num">Capacity</th>
                </tr>
              </thead>
              <tbody>
                {fund.lines.map((line, index) => (
                  <Fragment key={`${line.ruleCode}|${line.groupByValue ?? ''}|${index}`}>
                    <tr className={line.binding ? 'x-api-binding' : undefined}>
                      <td>{line.ruleName}<small>{line.ruleCode}{line.binding ? ' · binding' : ''}</small></td>
                      <td>{line.groupByValue || '—'}</td>
                      <td>{IMPACT_LABEL[line.impact] || line.impact}</td>
                      <td className="num"><Derived name="Now" how={() => lineHow(line, fund, report, 'baselineValue')}>{reading(line.baselineValue)}</Derived></td>
                      <td className="num"><Derived name="Limit" how={() => lineHow(line, fund, report, 'limitValue')}>{reading(line.limitValue)}</Derived>{line.limitDirection === 'MIN' ? <small>minimum</small> : null}</td>
                      <td className="num"><Derived name="Headroom" how={() => lineHow(line, fund, report, 'nativeHeadroom')}>{reading(line.nativeHeadroom)}</Derived></td>
                      <td className="num"><Derived name="Capacity" how={() => lineHow(line, fund, report, 'capacityPar')}>{line.capacityPar == null ? 'No cap' : money(line.capacityPar)}</Derived></td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

function kilobytes(chars: number): string {
  return `${(chars / 1024).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
}

function RawExchange({ variables, responseText, report, failed }: { variables: Record<string, unknown>; responseText: string; report: CapacityReport | null; failed: string | null }) {
  const status = failed ? 'Failed' : report?.errors.length ? 'Errors' : 'OK';
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Request and response</h2>
        <p>
          {status}
          {' · '}
          <Derived name="Size" how={() => ({ title: 'Response size', value: kilobytes(responseText.length), formula: 'Characters in the formatted JSON response, in kilobytes.' })}>{kilobytes(responseText.length).replace(' KB', '')}</Derived> KB
          {report && <>{' · took '}<Derived name="Elapsed" how={() => ({ title: 'Elapsed', value: seconds(report.elapsedMs), formula: 'Time the server took to answer the whole request, every fund included.' })}>{seconds(report.elapsedMs).replace('s', '')}</Derived> seconds</>}
        </p>
      </div>
      <div className="x-api-raw">
        <div>
          <h3>Query</h3>
          <pre>{SECURITY_CAPACITY_QUERY}</pre>
          <h3>Variables</h3>
          <pre>{JSON.stringify(variables, null, 2)}</pre>
        </div>
        <div>
          <h3>Response <button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(responseText)}>Copy</button></h3>
          <pre>{responseText}</pre>
        </div>
      </div>
    </section>
  );
}

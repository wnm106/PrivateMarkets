'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlQuery } from '@/lib/graphql';
import {
  FUND_BOOK_QUERY,
  ROWS_BY_SIZE,
  compactMoney,
  complianceStory,
  dryPowderRows,
  fundsStory,
  navRows,
  testRows,
  type FundBook,
} from '@/lib/home-fund-widgets';
import type { WidgetSize } from '@/lib/home-widgets';
import { useTemporalStore } from '@/lib/store';

/** A date-only knowledge date means everything known by the end of that day. */
const knowledgeArg = (value: string) => (!value ? null : /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value);

/**
 * One read of the Fund surface's book per scope, shared by every widget on the page that asks for
 * the same scope at the same dates. A widget with no scope reads with the top bar's pick and reads
 * again when that pick changes.
 */
const reads = new Map<string, Promise<{ book: FundBook | null; problem: string | null }>>();

function readBook(scope: string | null, asOfDate: string, knowledgeDate: string, version: number) {
  const key = `${scope || 'top'}|${asOfDate}|${knowledgeDate}|${scope ? 0 : version}`;
  let read = reads.get(key);
  if (!read) {
    // The scope goes into the query text too: urql shares one request between identical queries,
    // and two widgets pinned to different scopes must not share an answer.
    const query = `# scope: ${scope || 'top bar'}\n${FUND_BOOK_QUERY}`;
    read = graphqlQuery<{ fundSummaries: FundBook }>(
      query,
      { asOfDate: asOfDate || null, knowledgeDate: knowledgeArg(knowledgeDate) },
      'network-only',
      undefined,
      scope,
    ).then((result) => {
      const book = result.data?.fundSummaries || null;
      if (!book) reads.delete(key);
      return { book, problem: book ? null : result.error?.message || 'The funds could not be read.' };
    });
    reads.set(key, read);
  }
  return read;
}

export function useFundBook(scope: string | null, enabled: boolean): { book: FundBook | null; problem: string | null } {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const version = useTemporalStore((state) => state.viewScopeVersion);
  const [state, setState] = useState<{ book: FundBook | null; problem: string | null }>({ book: null, problem: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setState({ book: null, problem: null });
    void readBook(scope, asOfDate, knowledgeDate, version).then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [scope, asOfDate, knowledgeDate, version, enabled]);
  return state;
}

function how(title: string, value: string, formula: string, rows: Array<{ fundName: string; text: string }>): () => Derivation {
  return () => ({ title, value, formula, rows: rows.map((row) => ({ label: row.fundName, value: row.text })) });
}

function ScopeLine({ scope }: { scope: FundBook['scope'] }) {
  if (!scope) return null;
  return (
    <p className="hw-note">
      {scope.name}
      {scope.outside > 0 ? `: ${scope.outside} ${scope.outside === 1 ? 'fund' : 'funds'} left out` : ''}
    </p>
  );
}

function Waiting({ problem }: { problem: string | null }) {
  return problem ? <p className="home-empty">{problem}</p> : <p className="hw-note">Reading the funds…</p>;
}

export function FundsWidget({ size, book, problem }: { size: WidgetSize; book: FundBook | null; problem: string | null }) {
  if (!book) return <Waiting problem={problem} />;
  if (book.funds.length === 0) return <p className="home-empty">No funds in this scope.</p>;
  const story = fundsStory(book, ROWS_BY_SIZE[size]);
  const navText = compactMoney(story.nav);
  const dryText = compactMoney(story.dryPowder);
  const dates = `as of ${book.asOfDate}, known ${book.knowledgeDate.slice(0, 10)}`;
  return (
    <div className="hw-body">
      <div className="hw-kpis">
        <div className="hw-kpi">
          <span className="hw-kpi-label">NAV</span>
          <Derived
            name="NAV"
            className="hw-kpi-value"
            how={how('NAV', navText, `The NAV of every fund listed, added up, ${dates}. The Fund surface adds them the same way.`, navRows(book).map((row) => ({ fundName: row.fundName, text: compactMoney(row.value) })))}
          >
            {navText}
          </Derived>
        </div>
        <div className="hw-kpi">
          <span className="hw-kpi-label">Dry powder</span>
          <Derived
            name="Dry powder"
            className="hw-kpi-value hw-kpi-small"
            how={how('Dry powder', dryText, `Cash, plus commitments not yet called, plus what each credit facility can still lend, for every fund listed, ${dates}.`, dryPowderRows(book).map((row) => ({ fundName: row.fundName, text: compactMoney(row.value) })))}
          >
            {dryText}
          </Derived>
        </div>
      </div>
      {story.largest.length > 0 && (
        <ul className="hw-rows">
          {story.largest.map((fund) => (
            <li key={fund.fundId}>
              <Link href={`/funds/${fund.fundId}`} className="hw-row-name">{fund.fundName}</Link>
              <Derived
                name={`${fund.fundName} NAV`}
                className="hw-row-value"
                how={how(`${fund.fundName} NAV`, compactMoney(fund.nav), `The fund's NAV on the Fund surface, ${dates}.`, [{ fundName: fund.fundName, text: compactMoney(fund.nav) }])}
              >
                {compactMoney(fund.nav)}
              </Derived>
            </li>
          ))}
        </ul>
      )}
      {story.funds > story.largest.length && <p className="hw-note">The largest {story.largest.length} of {story.funds} funds.</p>}
      <ScopeLine scope={story.scope} />
      <Link href="/fund-surface" className="hw-more">Open the Fund surface</Link>
    </div>
  );
}

export function ComplianceWidget({ size, book, problem }: { size: WidgetSize; book: FundBook | null; problem: string | null }) {
  if (!book) return <Waiting problem={problem} />;
  if (book.funds.length === 0) return <p className="home-empty">No funds in this scope.</p>;
  const story = complianceStory(book, ROWS_BY_SIZE[size]);
  const resultsLine = `Tests scored on each fund listed, from its latest compliance results, as of ${book.asOfDate}.`;
  return (
    <div className="hw-body">
      <div className="hw-kpis">
        <div className="hw-kpi">
          <span className="hw-kpi-label">Breaches</span>
          <Derived
            name="Breaches"
            className={`hw-kpi-value${story.breaches > 0 ? ' is-bad' : ''}`}
            how={how('Breaches', String(story.breaches), `${resultsLine} A breach is a test past its limit.`, testRows(book, 'breaches').map((row) => ({ fundName: row.fundName, text: String(row.value) })))}
          >
            {story.breaches}
          </Derived>
        </div>
        <div className="hw-kpi">
          <span className="hw-kpi-label">Near a limit</span>
          <Derived
            name="Near a limit"
            className={`hw-kpi-value${story.warnings > 0 ? ' is-warn' : ''}`}
            how={how('Near a limit', String(story.warnings), `${resultsLine} A warning is a test inside its limit but past its warning level.`, testRows(book, 'warnings').map((row) => ({ fundName: row.fundName, text: String(row.value) })))}
          >
            {story.warnings}
          </Derived>
        </div>
      </div>
      {story.funds.length === 0 ? (
        <p className="hw-note">Every test passes on the {story.testsScored} scored.</p>
      ) : (
        <ul className="hw-rows">
          {story.funds.map((fund) => (
            <li key={fund.fundId} className="hw-row-stack">
              <span className="hw-row-line">
                <span className={`hw-tag ${fund.breaches > 0 ? 'is-bad' : 'is-warn'}`}>{fund.breaches > 0 ? 'Breach' : 'Near limit'}</span>
                <Link href={`/funds/${fund.fundId}`} className="hw-row-name">{fund.fundName}</Link>
                <Derived
                  name={`${fund.fundName} ${fund.breaches > 0 ? 'breaches' : 'near a limit'}`}
                  className="hw-row-value"
                  how={how(
                    `${fund.fundName} ${fund.breaches > 0 ? 'breaches' : 'near a limit'}`,
                    String(fund.breaches > 0 ? fund.breaches : fund.warnings),
                    fund.breaches > 0 ? `${resultsLine} Tests past their limit on this fund.` : `${resultsLine} Tests past their warning level on this fund.`,
                    fund.tests.map((test) => ({ fundName: test.ruleName, text: test.status })),
                  )}
                >
                  {fund.breaches > 0 ? fund.breaches : fund.warnings}
                </Derived>
              </span>
              {fund.tests.length > 0 && <span className="hw-row-sub">{fund.tests.map((test) => test.ruleName).join(', ')}</span>}
            </li>
          ))}
        </ul>
      )}
      {story.flagged > story.funds.length && <p className="hw-note">{story.funds.length} of {story.flagged} funds with a test past a limit or warning level.</p>}
      <ScopeLine scope={story.scope} />
      <Link href="/compliance" className="hw-more">Compliance results</Link>
    </div>
  );
}

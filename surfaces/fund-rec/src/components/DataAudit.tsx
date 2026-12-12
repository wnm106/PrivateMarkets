import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { millions, shortDate } from '../lib/format';
import type { TabKey } from '../lib/publish';
import type { FundRec, RecEvidence, RecRollCompareRow, RecRowFlag, RollCompareState } from '../lib/types';
import { RecBit, RecCell } from './RecInspect';

/*
 * Auditing the reconciliation from the data up.
 *
 * RowFlags marks a row of data with what has been said about it (an open item, a finding that cites it, a break, a tie
 * the agent verified), so a controller reading a data tab top to bottom sees the agent's and the reviewers' words on
 * each row. EvidenceList is the other direction: under a write-up, the rows it rests on, each with its figures and a
 * way to the tab that holds it. RollCompareSection is the roll-forward twice: built from the transactions on file, and
 * as the administrator presents it.
 */

const FLAG_WORD: Record<RecRowFlag['kind'], string> = { finding: 'Finding', item: 'Item', break: 'Break', verified: 'Verified by the agent' };
const FLAG_TONE: Record<RecRowFlag['state'], 'breach' | 'near' | 'ok' | 'na'> = { open: 'breach', waiting: 'near', settled: 'na', verified: 'ok' };
const FLAG_STATE: Record<RecRowFlag['state'], string> = { open: 'open', waiting: 'with the administrator', settled: 'decided', verified: '' };

/** What has been said about one row, as chips after its name. Each opens the decision desk, or the agent's review for a verified tie. */
export function RowFlags({ rec, row, onOpen }: { rec: FundRec; row: string; onOpen: (tab: TabKey) => void }) {
  const flags = rec.rowFlags?.[row] ?? [];
  if (!flags.length) return null;
  return (
    <span className="rec-flags">
      {flags.map((flag) => {
        const word = flag.kind === 'verified' ? FLAG_WORD.verified : `${FLAG_WORD[flag.kind]} ${FLAG_STATE[flag.state]}`.trim();
        return (
          <button
            key={`${flag.kind}:${flag.id}`} type="button" className={`da-st ${FLAG_TONE[flag.state]} rec-flag`}
            title={`${flag.title}${flag.says ? `. ${flag.says}` : ''}`}
            onClick={() => onOpen(flag.kind === 'verified' ? 'agent' : 'breaks')}
          >
            {word}
          </button>
        );
      })}
    </span>
  );
}

const figure = (value: number, unit: 'USD' | 'POINTS') => (unit === 'POINTS' ? value.toFixed(1) : `$${millions(value)}M`);

/** The rows a write-up rests on: what each shows, its figures (right-click for sources) and the tab that holds it. */
export function EvidenceList({ rec, id, onOpen }: { rec: FundRec; id: string; onOpen: (tab: TabKey) => void }) {
  const rows: RecEvidence[] = rec.evidence?.[id] ?? [];
  if (!rows.length) return null;
  return (
    <div className="rec-evidence">
      <strong>Evidence: the rows this rests on</strong>
      <ul>
        {rows.map((row) => (
          <li key={row.ref}>
            <span className="rec-evidence-row">
              {row.found && row.tab
                ? <button type="button" className="cr-link rec-pick" onClick={() => onOpen(row.tab as TabKey)}>{row.label}</button>
                : <span>{row.label}</span>}
              {row.figures.map((item) => (
                <RecBit key={item.label} className="rec-evidence-fig" sources={item.sources} display={figure(item.value, item.unit)}>
                  {item.label} <b>{figure(item.value, item.unit)}</b>
                </RecBit>
              ))}
              {!row.found && row.kind !== 'other' ? <span className="da-st na">No longer in this period</span> : null}
            </span>
            {row.says ? <span className="rec-evidence-says">{row.says}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const STATE_TONE: Record<RollCompareState, 'ok' | 'breach' | 'near' | 'na'> = { Ties: 'ok', Differs: 'breach', 'No transactions': 'near', 'No administrator roll-forward': 'na' };
const cell = (value: number | null) => (value == null ? '—' : Math.abs(value) < 0.5 ? '0.00' : millions(value));

/**
 * Our roll-forward from the transactions on file beside the administrator's. Every position is a row; the one picked
 * (?pos=) opens below with both build-ups column by column and the transactions ours is built from.
 */
export function RollCompareSection({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
  const host = useSurfaceHost();
  const [picked, setPicked] = host.useQueryParam('pos');
  const compare = rec.rollCompare;
  if (!compare?.present) {
    return (
      <section className="da-sec">
        <div className="da-sechead"><h2>Built from our transactions</h2><p>Our roll-forward for each position, from the transactions on file, beside the administrator&apos;s.</p></div>
        <div className="xp-empty">No transactions are on file for this fund&apos;s positions in the period, so there is nothing of ours to compare the administrator&apos;s roll-forward with. Load the period&apos;s transactions from your ledger, or book them here.</div>
      </section>
    );
  }
  const row = compare.rows.find((item) => item.id === picked) ?? compare.rows[0];
  const tolerance = compare.tolerance;
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Built from our transactions</h2>
        <p>Each position rolled from its opening value by the transactions on file, beside the administrator&apos;s roll-forward as presented, $M.</p>
      </div>
      <p className="rec-note">{compare.note}</p>
      <div className="da-gridwrap">
        <table className="da-grid rec-rollpick">
          <thead>
            <tr>
              <th>Position</th><th>Result</th><th>Furthest apart</th>
              <th className="num">Ours</th><th className="num">Administrator</th><th className="num">Difference</th>
              <th className="num">Transactions</th><th className="num">Not reached in our book</th>
            </tr>
          </thead>
          <tbody>
            {compare.rows.map((item) => {
              const index = item.worst ? compare.columns.findIndex((column) => column.key === item.worst!.key) : 11;
              const ours = item.worst ? item.worst.ours : item.ours[11];
              const admin = item.worst ? item.worst.admin : item.admin[11];
              const diff = item.worst ? item.worst.difference : item.diff[11];
              const count = String(item.transactions.length);
              return (
                <tr key={item.id} className={`${item.id === row.id ? 'on' : ''} ${item.state === 'Differs' ? 'flag' : ''}`}>
                  <td>
                    <button type="button" className="cr-link rec-pick" aria-pressed={item.id === row.id} onClick={() => setPicked(item.id)}>{item.name}</button>
                    <RowFlags rec={rec} row={`position:${item.id}`} onOpen={onOpen} />
                  </td>
                  <td><span className={`da-st ${STATE_TONE[item.state]}`}>{item.state}</span></td>
                  <td>{item.worst ? item.worst.label : item.state === 'Ties' ? 'Ending value' : '—'}</td>
                  <RecCell className="num" sources={item.oursSources[index]} display={cell(ours)} how={() => oursHow(item, index, compare.columns[index].label)}>{cell(ours)}</RecCell>
                  <RecCell className="num" sources={item.adminSources[index]} display={cell(admin)}>{cell(admin)}</RecCell>
                  <RecCell className={`num ${diff != null && Math.abs(diff) >= tolerance ? 'neg' : ''}`} sources={[...item.oursSources[index], ...item.adminSources[index]]} display={cell(diff)} how={() => diffHow(item, index, compare.columns[index].label)}>{cell(diff)}</RecCell>
                  <RecCell className="num" display={count} how={() => txnHow(item)}>{count}{item.unmapped ? <span className="da-st near da-gap">{item.unmapped} in no column</span> : null}</RecCell>
                  <RecCell className={`num ${item.unexplained ? 'neg' : ''}`} sources={item.bookEndingSources} display={cell(item.unexplained)} how={() => unexplainedHow(item)}>{cell(item.unexplained)}</RecCell>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3 className="rec-subhead">{row.name}: both build-ups, line by line</h3>
      <div className="da-gridwrap">
        <table className="da-grid">
          <thead><tr><th>Line</th><th className="num">From our transactions</th><th className="num">Administrator, as presented</th><th className="num">Ours less the administrator&apos;s</th></tr></thead>
          <tbody>
            {compare.columns.map((column, index) => {
              const value = row.diff[index];
              const off = value != null && Math.abs(value) >= tolerance;
              const text = value == null ? '—' : off ? millions(value) : 'Ties';
              return (
                <tr key={column.key} className={column.key === 'ending' || column.key === 'pl' ? 'total' : off ? 'flag' : ''}>
                  <td>{column.label}</td>
                  <RecCell className="num" sources={row.oursSources[index]} display={cell(row.ours[index])} how={() => oursHow(row, index, column.label)}>{cell(row.ours[index])}</RecCell>
                  <RecCell className="num" sources={row.adminSources[index]} display={cell(row.admin[index])} how={() => ({ title: `${row.name}: ${column.label}`, value: cell(row.admin[index]), formula: row.state === 'No administrator roll-forward' ? 'The administrator sent no roll-forward for this position.' : 'Read from the administrator\'s roll-forward record for the position.', rows: [] })}>{cell(row.admin[index])}</RecCell>
                  <RecCell className="num" sources={[...row.oursSources[index], ...row.adminSources[index]]} display={text} how={() => diffHow(row, index, column.label)}>
                    {value == null ? '—' : <span className={`da-st ${off ? 'breach' : 'ok'}`}>{text}</span>}
                  </RecCell>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {row.unrealizedFromBalances ? <p className="rec-note">No unrealized transactions are on file for this position, so unrealized is the change in our book&apos;s unrealized balance over the period.</p> : null}

      <h3 className="rec-subhead">{row.name}: the {row.transactions.length} transaction{row.transactions.length === 1 ? '' : 's'} on file for the period</h3>
      {row.transactions.length ? (
        <div className="da-gridwrap">
          <table className="da-grid">
            <thead><tr><th>Date</th><th>Transaction</th><th>Type</th><th>Column</th><th className="num">Amount ($M)</th></tr></thead>
            <tbody>
              {row.transactions.map((txn) => (
                <tr key={txn.id} className={txn.column ? '' : 'flag'}>
                  <RecCell sources={txn.sources} display={shortDate(txn.date)}>{shortDate(txn.date)}</RecCell>
                  <RecCell sources={txn.sources} display={txn.name}>{txn.name}</RecCell>
                  <RecCell sources={txn.sources} display={txn.type}>{txn.type}</RecCell>
                  <RecCell sources={txn.sources} display={txn.column ?? 'In no column'}>{txn.column ?? <span className="da-st near">In no column: type not known</span>}</RecCell>
                  <RecCell className="num" sources={txn.sources} display={millions(txn.amount, 3)}>{millions(txn.amount, 3)}</RecCell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="xp-empty">No transactions are on file for {row.name} in the period. Its side of the comparison is empty until they are loaded, so the administrator&apos;s figures stand unchecked.</div>}
    </section>
  );
}

function oursHow(row: RecRollCompareRow, index: number, label: string) {
  const title = `${row.name}: ${label}, from our transactions`;
  const value = cell(row.ours[index]);
  if (!row.transactions.some((txn) => txn.column)) return { title, value, formula: 'No transactions are on file for this position in the period, so there is no figure of ours.', rows: [] };
  if (index === 0) return { title, value, formula: 'Our book\'s fair value plus accrued interest at the prior certification.', rows: [] };
  if (index === 11) {
    return {
      title, value, formula: 'Beginning value, plus purchases, less repayments and sales, less interest and fees received, plus total P&L.',
      rows: [0, 1, 2, 3, 10].map((at) => ({ label: ['Beginning value', 'Purchases', 'Repayments and sales', 'Interest and fees received', '', '', '', '', '', '', 'Total P&L'][at], value: cell(row.ours[at]) })),
    };
  }
  if (index === 3) return { title, value, formula: 'What was earned in cash less what is still owed: opening accrued interest, plus interest and fees earned, less closing accrued interest.', rows: [] };
  if (index === 10) return { title, value, formula: 'Interest, fees, PIK, amortization, realized and unrealized added up.', rows: [4, 5, 6, 7, 8, 9].map((at) => ({ label: ['Interest', 'Fees and other', 'PIK', 'Amortization', 'Realized', 'Unrealized'][at - 4], value: cell(row.ours[at]) })) };
  if (index === 9 && row.unrealizedFromBalances) return { title, value, formula: 'No unrealized transactions on file: our book\'s unrealized balance at the period end less the balance at the prior certification.', rows: [] };
  const mine = row.transactions.filter((txn) => txn.column === label || (index === 2 && txn.column === 'Realized'));
  return {
    title, value,
    formula: mine.length ? `The sum of the ${mine.length} transaction${mine.length === 1 ? '' : 's'} of this kind in the period.` : 'No transactions of this kind in the period.',
    rows: mine.map((txn) => ({ label: `${shortDate(txn.date)} ${txn.name}`, value: millions(txn.amount, 3) })),
  };
}

function diffHow(row: RecRollCompareRow, index: number, label: string) {
  return {
    title: `${row.name}: ${label}, ours less the administrator's`,
    value: cell(row.diff[index]),
    formula: row.diff[index] == null ? 'One side has no figure, so there is no difference to show.' : 'The figure built from our transactions less the administrator\'s figure.',
    rows: [{ label: 'From our transactions', value: cell(row.ours[index]) }, { label: 'Administrator, as presented', value: cell(row.admin[index]) }],
  };
}

function txnHow(row: RecRollCompareRow) {
  return {
    title: `${row.name}: transactions on file`,
    value: String(row.transactions.length),
    formula: 'Every transaction loaded on the position and dated in the period, whichever ledger supplied it.',
    rows: row.transactions.slice(0, 40).map((txn) => ({ label: `${shortDate(txn.date)} ${txn.name} (${txn.column ?? 'in no column'})`, value: millions(txn.amount, 3) })),
  };
}

function unexplainedHow(row: RecRollCompareRow) {
  return {
    title: `${row.name}: not reached in our book`,
    value: cell(row.unexplained),
    formula: row.unexplained == null
      ? 'Needs our book\'s ending value and a build-up from transactions; one is not on file.'
      : 'Our book\'s own ending value (fair value plus accrued interest) less the ending value our transactions build to. Anything left is a transaction that was never loaded, or a balance that moved without one.',
    rows: [{ label: 'Our book\'s ending value', value: cell(row.bookEnding) }, { label: 'Built from our transactions', value: cell(row.ours[11]) }],
  };
}

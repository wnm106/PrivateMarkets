import { Fragment } from 'react';
import type { SurfaceDerivation } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { millions, shortDate } from '../lib/format';
import type { TabKey } from '../lib/publish';
import type { FundRec, RecEvidence, RecRollCompare, RecRollCompareRow, RecRowFlag, RollCompareState } from '../lib/types';
import { RecBit, RecCell, useRecLink, type RecLink } from './RecInspect';
import { rollWorking, type RollSide } from './roll-working';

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

const STATE_TONE: Record<RollCompareState, 'ok' | 'breach' | 'near' | 'na'> = {
  Ties: 'ok', Differs: 'breach', 'Ending not built': 'near', 'No transactions': 'near', 'No administrator roll-forward': 'na',
};
const cell = (value: number | null | undefined) => (value == null ? '—' : Math.abs(value) < 0.5 ? '0.00' : millions(value));
const ENDING = 11;

/** Our roll-forward for a position, for its worked-out panels: the build-up from our transactions, held against the administrator's and our book's. */
function oursSide(row: RecRollCompareRow, columns: RecRollCompare['columns'], link: RecLink): RollSide {
  const side: RollSide = {
    name: row.name, side: 'built from our transactions', keys: columns.map((column) => column.key), labels: columns.map((column) => column.label),
    values: row.ours, sources: row.oursSources, parts: row.oursParts, missing: row.missing,
  };
  side.checks = [
    { label: 'Administrator, as presented', value: row.admin[ENDING], how: adminHow(row, columns, ENDING, link) ?? undefined, sources: row.adminSources[ENDING] },
    { label: 'Ours less the administrator\'s', value: row.diff[ENDING], difference: true, how: () => diffHow(row, ENDING, 'Ending value', columns, link) },
    { label: 'Our book\'s ending value', value: row.bookEnding, sources: row.bookEndingSources },
    { label: 'Not reached in our book', value: row.bookEnding != null && row.ours[ENDING] != null ? row.bookEnding - (row.ours[ENDING] as number) : null, difference: true, how: () => unexplainedHow(row, columns, link) },
  ];
  return side;
}

/** The administrator's roll-forward as presented: its ending value is the reported one, fair value plus accrued. */
function adminSide(row: RecRollCompareRow, columns: RecRollCompare['columns']): RollSide {
  return {
    name: row.name, side: 'as the administrator presents it', keys: columns.map((column) => (column.key === 'ending' ? 'reported' : column.key)),
    labels: columns.map((column) => column.label), values: row.admin, sources: row.adminSources, parts: row.adminParts,
  };
}

function oursHow(row: RecRollCompareRow, index: number, columns: RecRollCompare['columns'], link: RecLink): (() => SurfaceDerivation) | undefined {
  const label = columns[index].label;
  if (!row.transactions.some((txn) => txn.column)) {
    return () => ({ title: label, value: cell(row.ours[index]), formula: `${row.name}: no transactions are on file for this position in the period, so there is no figure of ours.`, rows: [] });
  }
  const how = rollWorking(oursSide(row, columns, link), columns[index].key, link);
  return how ? () => how : undefined;
}

function adminHow(row: RecRollCompareRow, columns: RecRollCompare['columns'], index: number, link: RecLink): (() => SurfaceDerivation) | undefined {
  if (row.state === 'No administrator roll-forward') {
    return () => ({ title: columns[index].label, value: '—', formula: `${row.name}: the administrator sent no roll-forward for this position.`, rows: [] });
  }
  const side = adminSide(row, columns);
  const how = rollWorking(side, side.keys[index], link);
  return how ? () => how : undefined;
}

function diffHow(row: RecRollCompareRow, index: number, label: string, columns: RecRollCompare['columns'], link: RecLink): SurfaceDerivation {
  const ours = oursHow(row, index, columns, link);
  const admin = adminHow(row, columns, index, link);
  return {
    title: `${label}: ours less the administrator's`,
    value: cell(row.diff[index]),
    formula: row.diff[index] == null
      ? `${row.name}: one side has no figure, so there is no difference to show.${index === ENDING && row.missing ? ` ${row.missing}.` : ''}`
      : `${row.name}: the figure built from our transactions less the administrator's figure.`,
    rows: [
      { label: 'From our transactions', value: cell(row.ours[index]), ...(ours ? { how: ours } : link(row.oursSources[index], cell(row.ours[index]))) },
      { label: 'Administrator, as presented', value: cell(row.admin[index]), ...(admin ? { how: admin } : link(row.adminSources[index], cell(row.admin[index]))) },
    ],
  };
}

function unexplainedHow(row: RecRollCompareRow, columns: RecRollCompare['columns'], link: RecLink): SurfaceDerivation {
  const ours = oursHow(row, ENDING, columns, link);
  return {
    title: 'Not reached in our book',
    value: cell(row.unexplained),
    formula: row.unexplained == null
      ? `${row.name}: needs our book's ending value and a build-up from transactions; one is not on file.${row.missing ? ` ${row.missing}.` : ''}`
      : `${row.name}: our book's own ending value (fair value plus accrued interest) less the ending value our transactions build to. Anything left is a transaction that was never loaded, or a balance that moved without one.`,
    rows: [
      { label: 'Our book\'s ending value', value: cell(row.bookEnding), ...link(row.bookEndingSources, cell(row.bookEnding)) },
      { label: 'Built from our transactions', value: cell(row.ours[ENDING]), ...(ours ? { how: ours } : {}) },
    ],
  };
}

function txnHow(row: RecRollCompareRow, link: RecLink): SurfaceDerivation {
  return {
    title: 'Transactions on file',
    value: String(row.transactions.length),
    formula: `${row.name}: every transaction loaded on the position and dated in the period, whichever ledger supplied it.`,
    rows: row.transactions.slice(0, 40).map((txn) => ({
      label: txn.name, sub: `${shortDate(txn.date)} · ${txn.column ?? 'in no column'}`, value: millions(txn.amount, 3), ...link(txn.sources, millions(txn.amount, 3)),
    })),
  };
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`rec-chev${open ? ' open' : ''}`} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Our roll-forward from the transactions on file beside the administrator's. Every position is a row; opening one
 * (?pos=) shows, under it, both build-ups line by line and the transactions ours is built from.
 */
export function RollCompareSection({ rec, onOpen }: { rec: FundRec; onOpen: (tab: TabKey) => void }) {
  const host = useSurfaceHost();
  const link = useRecLink();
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
  const { columns, tolerance } = compare;
  return (
    <section className="da-sec">
      <div className="da-sechead">
        <h2>Built from our transactions</h2>
        <p>Each position rolled from its opening value by the transactions on file, beside the administrator&apos;s roll-forward as presented, $M. Open a position to see both build-ups line by line.</p>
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
              const open = item.id === picked;
              const index = item.worst ? columns.findIndex((column) => column.key === item.worst!.key) : ENDING;
              const ours = item.worst ? item.worst.ours : item.ours[ENDING];
              const admin = item.worst ? item.worst.admin : item.admin[ENDING];
              const diff = item.worst ? item.worst.difference : item.diff[ENDING];
              const count = String(item.transactions.length);
              const apart = item.worst ? item.worst.label : item.state === 'Ties' ? 'Ending value' : item.state === 'Ending not built' ? (item.missing ?? 'Ending value') : '—';
              return (
                <Fragment key={item.id}>
                  <tr className={`${open ? 'on' : ''} ${item.state === 'Differs' ? 'flag' : ''}`}>
                    <td>
                      <button type="button" className="cr-link rec-pick" aria-expanded={open} onClick={() => setPicked(open ? null : item.id)}>
                        <Chevron open={open} />{item.name}
                      </button>
                      <RowFlags rec={rec} row={`position:${item.id}`} onOpen={onOpen} />
                    </td>
                    <td><span className={`da-st ${STATE_TONE[item.state]}`}>{item.state}</span></td>
                    <td>{apart}</td>
                    <RecCell className="num" sources={item.oursSources[index]} display={cell(ours)} how={oursHow(item, index, columns, link)}>{cell(ours)}</RecCell>
                    <RecCell className="num" sources={item.adminSources[index]} display={cell(admin)} how={adminHow(item, columns, index, link)}>{cell(admin)}</RecCell>
                    <RecCell className={`num ${diff != null && Math.abs(diff) >= tolerance ? 'neg' : ''}`} sources={[...item.oursSources[index], ...item.adminSources[index]]} display={cell(diff)} how={() => diffHow(item, index, columns[index].label, columns, link)}>{cell(diff)}</RecCell>
                    <RecCell className="num" display={count} how={() => txnHow(item, link)}>{count}{item.unmapped ? <span className="da-st near da-gap">{item.unmapped} in no column</span> : null}</RecCell>
                    <RecCell className={`num ${item.unexplained ? 'neg' : ''}`} sources={item.bookEndingSources} display={cell(item.unexplained)} how={() => unexplainedHow(item, columns, link)}>{cell(item.unexplained)}</RecCell>
                  </tr>
                  {open ? (
                    <tr className="rec-rollopen">
                      <td colSpan={8}><RollCompareDetail row={item} columns={columns} tolerance={tolerance} link={link} /></td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** One position opened under its row: both build-ups line by line, then the transactions ours is built from. */
function RollCompareDetail({ row, columns, tolerance, link }: { row: RecRollCompareRow; columns: RecRollCompare['columns']; tolerance: number; link: RecLink }) {
  return (
    <div className="rec-rolldetail">
      <h4>Both build-ups, line by line</h4>
      <table className="da-grid">
        <thead><tr><th>Line</th><th className="num">From our transactions</th><th className="num">Administrator, as presented</th><th className="num">Ours less the administrator&apos;s</th></tr></thead>
        <tbody>
          {columns.map((column, index) => {
            const value = row.diff[index];
            const off = value != null && Math.abs(value) >= tolerance;
            const result = value == null ? '—' : off ? millions(value) : 'Ties';
            return (
              <tr key={column.key} className={column.key === 'ending' || column.key === 'pl' ? 'total' : off ? 'flag' : ''}>
                <td>{column.label}</td>
                <RecCell className="num" sources={row.oursSources[index]} display={cell(row.ours[index])} how={oursHow(row, index, columns, link)}>{cell(row.ours[index])}</RecCell>
                <RecCell className="num" sources={row.adminSources[index]} display={cell(row.admin[index])} how={adminHow(row, columns, index, link)}>{cell(row.admin[index])}</RecCell>
                <RecCell className="num" sources={[...row.oursSources[index], ...row.adminSources[index]]} display={result} how={() => diffHow(row, index, column.label, columns, link)}>
                  {value == null ? '—' : <span className={`da-st ${off ? 'breach' : 'ok'}`}>{result}</span>}
                </RecCell>
              </tr>
            );
          })}
        </tbody>
      </table>
      {row.missing ? <p className="rec-note">{row.missing}, so our ending value cannot be built and the position is not counted as a tie.</p> : null}
      {row.unrealizedFromBalances ? <p className="rec-note">No unrealized transactions are on file for this position, so unrealized is the change in our book&apos;s unrealized balance over the period.</p> : null}

      <h4>The transactions on file for the period</h4>
      {row.transactions.length ? (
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
      ) : <div className="xp-empty">No transactions are on file for {row.name} in the period. Its side of the comparison is empty until they are loaded, so the administrator&apos;s figures stand unchecked.</div>}
    </div>
  );
}

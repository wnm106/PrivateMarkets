'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ConfirmButton } from '@/components/feeds/ConfirmButton';
import { SourcePane, type SourcePick, type SourceTarget } from '@/components/feeds/SourcePane';
import { MatchSuggestions, type CloseMatch, type MadeMatch } from '@/components/feeds/MatchSuggestions';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import type { readNavReport } from '@tapestrai/mcp-server/src/feeds/nav-report';
import type { StageScreenProps } from './index';
import { useReportProgress } from './useProgress';

type NavReport = Awaited<ReturnType<typeof readNavReport>>;
type Statement = NavReport['report']['statements'][number];

const card: CSSProperties = { border: '1px solid var(--line)', borderRadius: 8, padding: 12, background: '#fff', display: 'grid', gap: 6, minWidth: 0 };
const label: CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: 0.4 };
const cell: CSSProperties = { padding: '3px 6px', borderBottom: '1px solid var(--line)', fontSize: 12, verticalAlign: 'top' };
const num: CSSProperties = { ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
const linkButton: CSSProperties = { border: 'none', background: 'none', padding: 0, font: 'inherit', cursor: 'pointer', textAlign: 'left', textDecoration: 'underline dotted', textUnderlineOffset: 3, color: 'inherit' };
const valueButton: CSSProperties = { ...linkButton, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const pageTag: CSSProperties = { marginLeft: 6, fontSize: 12, color: 'var(--ink-3)', whiteSpace: 'nowrap' };
/** The line pointed at, marked here as it is boxed in the report. */
const POINTED = '#fef9c3';

async function json<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'That could not be done');
  return data as T;
}

/** Whole dollars as $ millions; share counts and per-share amounts as printed. */
function amount(value: number | null | undefined, unit: string = 'AMOUNT'): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (unit === 'SHARES') return Math.round(value).toLocaleString('en-US');
  if (unit === 'PER_SHARE') return value.toFixed(2);
  const millions = value / 1e6;
  const text = Math.abs(millions).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return millions < 0 ? `(${text})` : text;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** A figure as the right-click panel shows it: in $ millions, as on the screen. */
const shown = (value: number | null | undefined, unit: string = 'AMOUNT') => `${amount(value, unit)}${unit === 'AMOUNT' && value != null ? ' $m' : ''}`;

function statementName(kind: string): string {
  return ({ BALANCE_SHEET: 'Balance sheet', OPERATIONS: 'Operations', CHANGES: 'Changes in net assets', CASH_FLOWS: 'Cash flows' } as Record<string, string>)[kind] || kind;
}

/**
 * A filed report the NAV reconciliation could not load on its own. The reasons
 * come first, then the fund to choose when the report does not name one on
 * file, and what the load would write: the report on the left, and on the right
 * the period and the date it compares with, the report's own checks, each
 * statement on the NAV chart with the lines behind each figure, the lines left
 * out, the schedule of investments, and a trial load. Each figure and each line
 * behind it shows the page it was read from; choosing one boxes it in the
 * report, and choosing a value outlined in the report marks the line it went to.
 */
export function NavReportStage({ stage, busy, onComplete, onProgress }: StageScreenProps) {
  const selection = Array.isArray(stage.args.entityIds) ? stage.args.entityIds.map(String).filter(Boolean) : [];
  return (
    <NavReportScreen
      fileId={String(stage.args.importInstanceId || '')}
      selectionKey={selection.join(',')}
      periodEnd={String(stage.args.periodEnd || '')}
      busy={busy}
      onComplete={onComplete}
      onProgress={onProgress}
    />
  );
}

/**
 * A report the run has loaded, shown as the check screen shows it but with
 * nothing to choose or confirm: the report on the left, and on the right the
 * fund it went onto, the report's own checks, each statement on the NAV chart
 * with the lines behind each figure, the lines left out and the schedule. It is
 * read again from the stored file, without a trial load. A report that loaded
 * on its own never stops at the check screen, so this is where its mapping is seen.
 */
export function NavReportLoaded({ fileId, fundId, periodEnd }: { fileId: string; fundId: string; periodEnd: string }) {
  return <NavReportScreen fileId={fileId} fundId={fundId} periodEnd={periodEnd} readOnly />;
}

function NavReportScreen({ fileId, selectionKey = '', fundId = '', periodEnd, readOnly = false, busy = false, onComplete, onProgress }: {
  fileId: string;
  selectionKey?: string;
  /** The fund the report was loaded onto, when it has been. */
  fundId?: string;
  periodEnd: string;
  /** Loaded already: nothing to choose, accept or confirm, and no trial load. */
  readOnly?: boolean;
  busy?: boolean;
  onComplete?: StageScreenProps['onComplete'];
  onProgress?: StageScreenProps['onProgress'];
}) {
  const [chosenFund, setChosenFund] = useState(fundId);
  const [report, setReport] = useState<NavReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [pointing, setPointing] = useState<SourceTarget | null>(null);
  /** The chart line pointed at, so it is marked here as well as in the report. */
  const [pointedLine, setPointedLine] = useState<string | null>(null);
  const [open, setOpen] = useState<string>('BALANCE_SHEET');
  const linesRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  /** The report fills the height of the area the page scrolls in, under the app's bars, and stays in view. */
  const [paneHeight, setPaneHeight] = useState(640);
  useEffect(() => {
    let area: HTMLElement | null = sourceRef.current?.parentElement ?? null;
    while (area && !/(auto|scroll)/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
    const measure = () => setPaneHeight(Math.max(420, (area ? area.clientHeight : window.innerHeight) - 16));
    measure();
    const observer = new ResizeObserver(measure);
    if (area) observer.observe(area);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [Boolean(report)]);
  /** Bumped after a suggestion is accepted, so the report is read again with the wording on file. */
  const [reread, setReread] = useState(0);

  useEffect(() => {
    if (!fileId) {
      setError('This stage was not given a file.');
      return;
    }
    let live = true;
    setError(null);
    const query = new URLSearchParams({
      ...(chosenFund ? { fundId: chosenFund } : {}),
      ...(selectionKey ? { entityIds: selectionKey } : {}),
      ...(periodEnd ? { periodEnd } : {}),
      ...(readOnly ? { trial: 'false' } : {}),
    });
    json<NavReport>(`/api/feeds/position-file/${fileId}/nav-report?${query}`)
      .then((next) => live && setReport(next))
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [fileId, chosenFund, selectionKey, periodEnd, readOnly, reread]);

  /** Show lines of a statement in the report: those rows' cells in that column are boxed. Which table the file loads is left as it is. */
  const show = useCallback((tableId: string, rows: number[], column: string | null, text: string, lineKey: string | null = null) => {
    if (!rows.length) return;
    setPointing({ tableId, row: rows[0], column: column || undefined, also: rows.slice(1).map((row) => ({ row, column: column || undefined })), label: text });
    setPointedLine(lineKey);
  }, []);

  /** A value chosen in the report: open its statement here and mark the chart line it went to. */
  const picked = useCallback((pick: SourcePick) => {
    for (const statement of report?.report.statements ?? []) {
      if (statement.tableId !== pick.tableId) continue;
      setOpen(statement.kind);
      const line = statement.lines.find((item) => item.rows.includes(pick.row));
      if (line) {
        setPointing({ tableId: pick.tableId, row: pick.row, column: pick.column, label: `${line.name} (${statementName(statement.kind)})` });
        setPointedLine(`${statement.kind}:${line.code}`);
        return;
      }
      const left = statement.unmapped.find((entry) => entry.row === pick.row);
      setPointing({ tableId: pick.tableId, row: pick.row, column: pick.column, label: left ? `${left.label}: left out, ${left.reason}` : 'Not on the NAV chart' });
      setPointedLine(left ? `${statement.kind}:left:${left.row}` : null);
      return;
    }
    setPointing({ tableId: pick.tableId, row: pick.row, column: pick.column, label: pick.column });
    setPointedLine(null);
  }, [report]);

  // Bring the line chosen in the report into view here.
  useEffect(() => {
    if (!pointedLine) return;
    linesRef.current?.querySelector(`[data-line="${CSS.escape(pointedLine)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [pointedLine, open]);

  async function confirm() {
    if (!onComplete) return;
    setWorking(true);
    setError(null);
    try {
      await onComplete('confirmed', {
        fundId: report?.fund?.id || chosenFund || null,
        confirmed: true,
        periodEnd: report?.report.periodEnd || periodEnd || null,
        comparativeDate: report?.report.comparativeDate || null,
        holds: report?.holds ?? [],
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setWorking(false);
    }
  }

  const closeMatches = useMemo<{ close: CloseMatch[]; made: MadeMatch[] }>(() => {
    if (!report) return { close: [], made: [] };
    const close: CloseMatch[] = [];
    const made: MadeMatch[] = [];
    if (!report.fund && report.fundSuggestions.length && report.report.entityName) {
      close.push({ key: 'fund', wording: report.report.entityName, where: 'Fund', target: { kind: 'record', domainCode: 'FUND' }, suggestions: report.fundSuggestions });
    }
    if (report.fund?.nameMatch && report.fund.nameMatch.by !== 'name') {
      made.push({ key: 'fund', wording: report.report.entityName || '', where: 'Fund', name: report.fund.name, by: report.fund.nameMatch.by, confidence: report.fund.nameMatch.confidence });
    }
    for (const match of report.positionMatches) {
      if (!match.matched && match.suggestions.length) {
        close.push({ key: `row-${match.row}`, wording: match.company, where: 'Schedule row', target: { kind: 'record', domainCode: 'POSITION' }, suggestions: match.suggestions });
      }
      if (match.matched && match.matched.by !== 'name') {
        made.push({ key: `row-${match.row}`, wording: match.company, where: 'Schedule row', name: `${match.matched.name} (${match.matched.code})`, by: match.matched.by, confidence: match.matched.confidence });
      }
    }
    for (const trial of [report.trial?.statement, report.trial?.positions]) {
      for (const item of trial?.suggestions ?? []) {
        close.push({ key: `value-${item.attributeCode}-${item.value}`, wording: item.value, where: item.attributeCode, target: item.target, suggestions: item.suggestions });
      }
      for (const item of trial?.matched ?? []) {
        made.push({ key: `made-${item.kind}-${item.entityCode}-${item.attributeCode || ''}`, wording: item.value, where: item.attributeCode || item.domainCode, name: item.targetName, by: item.matchedBy, confidence: item.confidence });
      }
    }
    // A loaded report shows the matches made; a suggestion is accepted only before it loads.
    return { close: readOnly ? [] : close, made };
  }, [report, readOnly]);
  const unmapped = useMemo(() => (report ? report.report.statements.flatMap((item) => item.unmapped.map((entry) => ({ ...entry, statement: item }))) : []), [report]);
  const notTied = report?.checks.notTied ?? [];
  useReportProgress(onProgress, report && !readOnly ? {
    parts: [
      { label: 'Choose the fund', done: Boolean(report.fund), note: report.fund ? report.fund.name : 'Not found from the report' },
      { label: 'Read why the report was held', done: true, note: plural(report.holds.length, 'reason') },
      { label: 'Check the period and the date it compares with', done: Boolean(report.report.periodEnd), note: report.report.comparativeDate ? `${report.report.periodEnd} against ${report.report.comparativeDate}` : report.report.periodEnd || undefined },
      { label: 'Check the report\'s own checks', done: true, note: `${report.checks.ties} of ${report.checks.total} tie` },
      { label: 'Check the lines left out', done: true, note: plural(unmapped.length, 'line') },
      { label: 'Confirm and load', done: false },
    ],
  } : null);

  if (error && !report) return <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>;
  if (!report) return <div style={{ color: 'var(--ink-3)' }}>Reading the report…</div>;

  const disabled = busy || working;
  const statementTrial = report.trial?.statement;
  const positionTrial = report.trial?.positions;
  const columnOf = (statement: Statement, which: 'period' | 'comparative') => (which === 'period' ? statement.periodColumn : statement.comparativeColumn);
  /** Every table of the report whose values are outlined on its pages. */
  const marks = [...report.report.statements.map((statement) => statement.tableId), ...(report.report.schedule ? [report.report.schedule.tableId] : [])];
  /** A figure that boxes, in the report, the cells it was read from. */
  /** How a chart line's figure was read: the report lines behind it, each with what it says and its page. */
  const lineHow = (statement: Statement, line: Statement['lines'][number], which: 'period' | 'comparative'): Derivation => {
    const value = which === 'period' ? line.period : line.comparative;
    const date = which === 'period' ? report.report.periodEnd : report.report.comparativeDate;
    const column = columnOf(statement, which);
    const parts = (which === 'period' ? line.fromPeriod : line.fromComparative) ?? [];
    const sum = parts.reduce<number>((total, part) => total + (part ?? 0), 0);
    const from = line.from.length > 1
      ? Math.abs(sum - (value ?? 0)) < 0.5
        ? `The sum of the ${line.from.length} report lines mapped to ${line.name}, read from the “${column}” column.`
        : `The figure the ${line.from.length} report lines mapped to ${line.name} agree on, read from the “${column}” column.`
      : line.from.length === 1 ? `Read from the report line “${line.from[0]}”, in the “${column}” column.` : `No report line maps to ${line.name}.`;
    return {
      title: `${line.name} at ${date}`,
      value: shown(value, line.unit),
      formula: [
        value == null ? `The report gives no figure for ${line.name} at ${date}.` : from,
        line.detail > 0 ? `The report's total is used; ${plural(line.detail, 'line')} under it are detail and are not added again.` : '',
        readOnly ? 'It was loaded as the administrator\'s figure on the fund\'s NAV statement.' : 'The load writes it as the administrator\'s figure on the fund\'s NAV statement.',
      ].filter(Boolean).join(' '),
      rows: line.from.map((source, index) => ({
        label: source,
        sub: line.pages[index] != null ? `p. ${line.pages[index]}` : undefined,
        value: parts.length ? shown(parts[index], line.unit) : '—',
      })),
    };
  };
  /** One report line behind a chart line: what it says, where it is printed, and where it went. */
  const sourceHow = (statement: Statement, line: Statement['lines'][number], index: number) => (): Derivation => ({
    title: line.from[index],
    value: shown(line.fromPeriod?.[index], line.unit),
    formula: `A line of the ${statementName(statement.kind).toLowerCase()} statement${line.pages[index] != null ? ` on page ${line.pages[index]}` : ''}, mapped to the NAV chart line ${line.name}${line.from.length > 1 ? ` with ${plural(line.from.length - 1, 'other line')}` : ''}.`,
    rows: [
      { label: report.report.periodEnd || 'Period end', sub: columnOf(statement, 'period') || undefined, value: shown(line.fromPeriod?.[index], line.unit) },
      ...(statement.comparativeColumn ? [{ label: report.report.comparativeDate || 'Compared with', sub: statement.comparativeColumn, value: shown(line.fromComparative?.[index], line.unit) }] : []),
      { label: `Chart line: ${line.name}`, value: shown(line.period, line.unit), how: () => lineHow(statement, line, 'period') },
    ],
  });
  const figure = (statement: Statement, line: Statement['lines'][number], which: 'period' | 'comparative') => (
    <Derived name={`${line.name} at ${which === 'period' ? report.report.periodEnd : report.report.comparativeDate}`} how={() => lineHow(statement, line, which)}>
      {rawFigure(statement, line, which)}
    </Derived>
  );
  const rawFigure = (statement: Statement, line: Statement['lines'][number], which: 'period' | 'comparative') => {
    const value = which === 'period' ? line.period : line.comparative;
    if (value == null) return amount(value, line.unit);
    const date = which === 'period' ? report.report.periodEnd : report.report.comparativeDate;
    return (
      <button
        type="button"
        style={valueButton}
        title={`Show where this figure was read${line.rows.length > 1 ? `: ${plural(line.rows.length, 'line')} added up` : ''}`}
        onClick={() => show(statement.tableId, line.rows, columnOf(statement, which), `${line.name} at ${date}`, `${statement.kind}:${line.code}`)}
      >
        {amount(value, line.unit)}
      </button>
    );
  };

  const checksHow = (): Derivation => ({
    title: 'The report\'s own checks',
    value: `${report.checks.ties} of ${report.checks.total} tie`,
    formula: 'Each subtotal, total and share-class NAV figure the report prints is added up again from the lines under it. A check ties when the two agree; those that do not are listed with what each side says.',
    rows: notTied.map((item) => ({ label: item.label, sub: `${item.where} · ${item.result}`, value: shown(item.difference) })),
  });
  const checkHow = (item: (typeof notTied)[number]) => (): Derivation => ({
    title: item.label,
    value: shown(item.difference),
    formula: `The figure printed in the report at ${item.where}, set against what the lines under it add up to. The difference is the printed figure less the sum.`,
    rows: [
      { label: 'Printed', value: shown(item.reported) },
      { label: 'Adds up to', value: shown(item.computed) },
      { label: 'Difference', value: shown(item.difference) },
    ],
  });
  const periodHow = (): Derivation => ({
    title: 'Period end',
    value: report.report.periodEnd || 'not found',
    formula: report.report.comparativeDate
      ? `The date of the column the statements are read from. The report compares it with ${report.report.comparativeDate}, ${plural(report.report.months || 0, 'month')} earlier, and the flows in between are that many months.`
      : 'The date of the column the statements are read from. The report prints no earlier date to compare it with.',
    rows: report.report.statements.map((statement) => ({ label: statementName(statement.kind), sub: statement.comparativeColumn ? `and “${statement.comparativeColumn}”` : undefined, value: statement.periodColumn || '—' })),
  });
  const chartHow = (statement: Statement) => (): Derivation => ({
    title: `${statementName(statement.kind)}: chart lines`,
    value: String(statement.lines.length),
    formula: `The NAV chart lines this statement fills, each from the report lines whose wording its rules take${statement.unmapped.length ? `; ${plural(statement.unmapped.length, 'line')} of the report took none` : ''}.`,
    rows: [
      ...statement.lines.map((line) => ({ label: line.name, sub: line.from.join('; '), value: shown(line.period, line.unit), how: () => lineHow(statement, line, 'period') })),
      ...statement.unmapped.map((entry) => ({ label: `Left out: ${entry.label}`, sub: entry.reason, value: '—' })),
    ],
  });
  const schedule = report.report.schedule;
  const scheduleHow = (): Derivation => ({
    title: 'Schedule of investments',
    value: schedule ? `${schedule.investments} at ${schedule.date}` : 'none',
    formula: schedule ? `The investments listed in the schedule at ${schedule.date}, by asset class. Each is a position of the fund.` : 'The report has no schedule of investments at the period end.',
    rows: (schedule?.classes ?? []).map((item) => ({ label: item.name || 'Unclassified', sub: `${item.investments} investments`, value: shown(item.fairValue), how: classHow(item, 'fairValue') })),
  });
  const classHow = (item: NonNullable<typeof schedule>['classes'][number], which: 'investments' | 'cost' | 'fairValue') => (): Derivation => ({
    title: `${item.name || 'Unclassified'}: ${which === 'investments' ? 'investments' : which === 'cost' ? 'cost' : 'fair value'}`,
    value: which === 'investments' ? String(item.investments) : shown(item[which]),
    formula: which === 'investments'
      ? `The investments the schedule lists under ${item.name || 'no asset class'}.`
      : `The sum of the ${which === 'cost' ? 'cost' : 'fair value'} of the ${plural(item.investments, 'investment')} the schedule lists under ${item.name || 'no asset class'}, as printed.`,
    rows: [
      { label: 'Investments', value: String(item.investments) },
      { label: 'Cost', value: shown(item.cost) },
      { label: 'Fair value', value: shown(item.fairValue) },
    ],
  });
  type Trial = NonNullable<typeof statementTrial>;
  const trialHow = (name: string, trial: Trial) => (): Derivation => ({
    title: `What the load would do: ${name}`,
    value: `${trial.values.created} added`,
    formula: 'A trial load through the standard loader that writes nothing: each value is set against what is on file for the same record and date.',
    rows: [
      ...trial.records.map((item, index) => ({ label: `Record ${index + 1}`, value: 'created' in item && typeof item.created === 'number' ? `${item.created} created, ${(item as { matched?: number }).matched ?? 0} matched` : item.created ? 'created' : 'matched' })),
      { label: 'Values added', value: String(trial.values.created) },
      { label: 'Values changed', value: String(trial.values.updated) },
      { label: 'Already on file', value: String(trial.values.unchanged) },
      { label: 'Refused', value: String(trial.rejects.length) },
    ],
  });

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {error && <div role="alert" style={{ color: 'var(--red)' }}>{error}</div>}
      <div className="stage-split stage-split-file-first">
        <div className="stage-source" ref={sourceRef}>
          <SourcePane instanceId={fileId} fileName={report.fileName} target={pointing} marks={marks} onPick={picked} height={paneHeight} />
        </div>

        <div ref={linesRef} style={{ display: 'grid', gap: 10, minWidth: 0, alignContent: 'start' }}>
          {!readOnly && report.holds.length > 0 && (
            <div style={{ ...card, borderColor: '#f79009', background: '#fffaeb' }} role="status">
              <span style={label}>Why this needs you</span>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                {report.holds.map((hold) => <li key={hold}>{hold}</li>)}
              </ul>
              <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>Everything else in the run goes on without a person. Loading confirms you have looked at these.</span>
            </div>
          )}

          <div style={card}>
            <span style={label}>Fund</span>
            {report.fund
              ? <span style={{ fontSize: 13 }}><b>{report.fund.name}</b> ({report.fund.code}). {report.fundNote}</span>
              : <span style={{ fontSize: 13, color: '#b42318' }}>{report.fundNote}</span>}
            {!readOnly && <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
              <span>{report.fund ? 'Load it onto another fund' : 'Choose the fund the report is for'}</span>
              <select aria-label="Fund the report is for" value={chosenFund || report.fund?.id || ''} disabled={disabled} onChange={(event) => { setReport(null); setChosenFund(event.target.value); }}>
                {!report.fund && <option value="">Choose a fund</option>}
                {report.fundChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.name} ({choice.code})</option>)}
              </select>
            </label>}
          </div>

          {(closeMatches.close.length > 0 || closeMatches.made.length > 0) && (
            <div style={card}>
              <span style={label}>Close matches</span>
              <MatchSuggestions
                close={closeMatches.close}
                made={closeMatches.made}
                disabled={disabled}
                onAccepted={(match, suggestion) => {
                  setReport(null);
                  if (match.key === 'fund') setChosenFund(suggestion.id);
                  setReread((value) => value + 1);
                }}
              />
            </div>
          )}

          <div style={card}>
            <span style={label}>What this is</span>
            <span style={{ fontSize: 14 }}>
              <b>{report.report.form ? `${report.report.form} ` : ''}{report.report.entityName || report.fileName}</b>
            </span>
            <span style={{ fontSize: 13 }}>
              Period end <Derived name="Period end" how={periodHow}><b>{report.report.periodEnd || 'not found'}</b></Derived>
              {report.report.comparativeDate ? <>, compared with <Derived name="Compared with" how={periodHow}><b>{report.report.comparativeDate}</b></Derived> (<Derived name="Months of flows" how={periodHow}>{plural(report.report.months || 0, 'month')}</Derived> of flows)</> : null}.
            </span>
            {report.fund && report.statement && (
              <span style={{ fontSize: 13 }}>
                {readOnly
                  ? <>Loaded onto <b>{report.fund.name}</b> ({report.fund.code}) as the administrator&apos;s figures, on its NAV statement {report.statement.code}.</>
                  : <>Loads onto <b>{report.fund.name}</b> ({report.fund.code}) as the administrator&apos;s figures, on {report.statement.exists ? 'its NAV statement' : 'a new NAV statement'} {report.statement.code}.</>}
              </span>
            )}
            {report.problems.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#b42318' }}>
                {report.problems.map((problem) => <li key={problem}>{problem}</li>)}
              </ul>
            )}
          </div>

          <div style={card}>
            <span style={label}>The report&apos;s own checks</span>
            <span style={{ fontSize: 13 }}>
              {report.checks.total === 0
                ? 'The report has no subtotals or share classes to check.'
                : <><Derived name="Checks that tie" how={checksHow}><b>{report.checks.ties} of {report.checks.total}</b></Derived> of its subtotals, totals and share-class NAV checks tie.</>}
            </span>
            {notTied.length > 0 && (
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <thead><tr><th style={cell}>Check</th><th style={num}>Printed</th><th style={num}>Adds up to</th><th style={num}>Difference</th></tr></thead>
                <tbody>
                  {notTied.map((item) => (
                    <tr key={`${item.label}-${item.where}`}>
                      <td style={cell}>{item.label}<div style={{ color: 'var(--ink-3)' }}>{item.where} · {item.result}</div></td>
                      <td style={num}><Derived name={`${item.label}: printed`} how={checkHow(item)}>{amount(item.reported)}</Derived></td>
                      <td style={num}><Derived name={`${item.label}: adds up to`} how={checkHow(item)}>{amount(item.computed)}</Derived></td>
                      <td style={num}><Derived name={`${item.label}: difference`} how={checkHow(item)}>{amount(item.difference)}</Derived></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {report.report.statements.map((statement) => {
            const isOpen = open === statement.kind;
            return (
              <div key={statement.kind} style={card}>
                <button type="button" onClick={() => setOpen(isOpen ? '' : statement.kind)} aria-expanded={isOpen} style={{ ...linkButton, textDecoration: 'none', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={label}>{statementName(statement.kind)}</span>
                  <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>
                    <Derived name={`${statementName(statement.kind)}: chart lines`} how={chartHow(statement)}>{plural(statement.lines.length, 'chart line')}{statement.unmapped.length ? `, ${plural(statement.unmapped.length, 'line')} left out` : ''}</Derived> {isOpen ? '▾' : '▸'}
                  </span>
                </button>
                {isOpen && (
                  <>
                    <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>
                      Read from “{statement.periodColumn || 'no column'}”{statement.comparativeColumn ? ` and “${statement.comparativeColumn}”` : ''}.
                    </span>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                        <thead>
                          <tr>
                            <th style={cell}>NAV chart line</th>
                            <th style={num}>{report.report.periodEnd}</th>
                            {statement.comparativeColumn && <th style={num}>{report.report.comparativeDate}</th>}
                            <th style={cell}>From the report</th>
                          </tr>
                        </thead>
                        <tbody>
                          {statement.lines.map((line) => (
                            <tr key={line.code} data-line={`${statement.kind}:${line.code}`} style={pointedLine === `${statement.kind}:${line.code}` ? { background: POINTED } : undefined}>
                              <td style={cell}>{line.name}{line.note && <div style={{ color: '#b42318' }}>{line.note}</div>}</td>
                              <td style={num}>{figure(statement, line, 'period')}</td>
                              {statement.comparativeColumn && <td style={num}>{figure(statement, line, 'comparative')}</td>}
                              <td style={cell}>
                                {line.from.map((source, index) => (
                                  <div key={`${line.code}-${index}`}>
                                    <Derived name={source} how={sourceHow(statement, line, index)}>
                                      <button type="button" style={linkButton} title="Show this line in the report" onClick={() => show(statement.tableId, [line.rows[index]], columnOf(statement, 'period'), source, `${statement.kind}:${line.code}`)}>{source}</button>
                                      {line.pages[index] != null && <span style={pageTag}>p. {line.pages[index]}</span>}
                                    </Derived>
                                  </div>
                                ))}
                                {line.detail > 0 && <div style={{ color: 'var(--ink-3)' }}>The report&apos;s total is used; {plural(line.detail, 'line')} under it are detail.</div>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {statement.unmapped.length > 0 && (
                      <div style={{ display: 'grid', gap: 4 }}>
                        <span style={label}>Left out</span>
                        {statement.unmapped.map((entry) => (
                          <span key={`${entry.row}-${entry.label}`} data-line={`${statement.kind}:left:${entry.row}`} style={{ fontSize: 12, ...(pointedLine === `${statement.kind}:left:${entry.row}` ? { background: POINTED } : {}) }}>
                            <button type="button" style={linkButton} onClick={() => show(statement.tableId, [entry.row], null, entry.label, `${statement.kind}:left:${entry.row}`)}>{entry.section ? `${entry.section}: ` : ''}{entry.label}</button>
                            <span style={{ color: 'var(--ink-3)' }}> — {entry.reason}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}

          <div style={card}>
            <span style={label}>Schedule of investments</span>
            {report.report.schedule ? (
              <>
                <span style={{ fontSize: 13 }}>
                  <Derived name="Investments in the schedule" how={scheduleHow}><b>{plural(report.report.schedule.investments, 'investment')}</b></Derived> at {report.report.schedule.date}, each {readOnly ? 'loaded' : 'loads'} as a position of the fund.
                </span>
                <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr><th style={cell}>Asset class</th><th style={num}>Investments</th><th style={num}>Cost</th><th style={num}>Fair value</th></tr></thead>
                  <tbody>
                    {report.report.schedule.classes.map((item) => (
                      <tr key={item.name}>
                        <td style={cell}>{item.name || 'Unclassified'}</td>
                        <td style={num}><Derived name={`${item.name || 'Unclassified'}: investments`} how={classHow(item, 'investments')}>{item.investments}</Derived></td>
                        <td style={num}><Derived name={`${item.name || 'Unclassified'}: cost`} how={classHow(item, 'cost')}>{amount(item.cost)}</Derived></td>
                        <td style={num}><Derived name={`${item.name || 'Unclassified'}: fair value`} how={classHow(item, 'fairValue')}>{amount(item.fairValue)}</Derived></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {report.report.schedules.filter((item) => !item.loaded).map((item) => (
                  <span key={String(item.date)} style={{ fontSize: 12, color: 'var(--ink-3)' }}>The schedule at {item.date} ({plural(item.investments, 'investment')}) is checked but not loaded.</span>
                ))}
              </>
            ) : (
              <span style={{ fontSize: 13, color: 'var(--ink-3)' }}>No schedule of investments at the period end, so no positions load.</span>
            )}
          </div>

          {!readOnly && <div style={card}>
            <span style={label}>What the load would do</span>
            {!report.trial ? (
              <span style={{ fontSize: 13, color: 'var(--ink-3)' }}>No trial was run, because the report is not ready to load.</span>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                {statementTrial && (
                  <li><Derived name="What the load would do: NAV statement" how={trialHow('NAV statement', statementTrial)}>
                    NAV statement: {statementTrial.records.map((item) => `${item.created ? 'created' : 'matched'}`).join(', ')}; {plural(statementTrial.values.created, 'value')} added, {statementTrial.values.updated} changed, {statementTrial.values.unchanged} already on file.
                  </Derived></li>
                )}
                {positionTrial && (
                  <li><Derived name="What the load would do: positions" how={trialHow('Positions', positionTrial as Trial)}>
                    Positions: {positionTrial.records.map((item) => `${item.created} created, ${item.matched} matched${item.failed ? `, ${item.failed} refused` : ''}`).join('; ')}; {plural(positionTrial.values.created, 'value')} added, {positionTrial.values.updated} changed.
                  </Derived></li>
                )}
                {[statementTrial, positionTrial].filter(Boolean).flatMap((trial) => trial!.rejects).slice(0, 8).map((reject, index) => (
                  <li key={`reject-${index}`} style={{ color: '#b42318' }}>{reject.entityCode}{reject.attributeCode ? ` ${reject.attributeCode}` : ''}: {reject.message}</li>
                ))}
                {[statementTrial, positionTrial].some((trial) => trial && trial.resolutions - (trial.closeRecords ?? 0) > 0) && (
                  <li style={{ color: '#b42318' }}>Some records match more than one stored record. Resolve them in Load data before loading.</li>
                )}
                {[statementTrial, positionTrial].some((trial) => trial && (trial.closeRecords ?? 0) > 0) && (
                  <li style={{ color: '#b42318' }}>Some records are close to a stored record but not the same. Use the stored record or create a new one in Load data before loading.</li>
                )}
              </ul>
            )}
          </div>}
        </div>
      </div>

      {!readOnly && onComplete && <span style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <ConfirmButton className="load-btn sec" disabled={disabled} confirmLabel="Yes, stop the run" title="Nothing has been loaded." onConfirm={() => void onComplete('abandoned', {})}>Stop this run</ConfirmButton>
        <button type="button" className="load-btn" disabled={disabled || !report.ready} onClick={confirm}>
          {working || busy ? 'Working…' : report.holds.length ? 'I have checked these, load the report' : 'This is right, load the report'}
        </button>
      </span>}
    </div>
  );
}

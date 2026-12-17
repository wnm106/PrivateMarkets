import type { ExcelAuth } from '../lib/auth';
import type { GraphQLClient } from '../lib/graphql';
import {
  EXCEL_REPORTS_QUERY,
  groupReports,
  localToday,
  runTarget,
  utcToday,
  type ReportChoice,
  type ReportGroup,
  type ReportsClient,
  type ReportStamp,
  type RunTarget,
} from '../lib/report-run';
import { SEARCH_ENTITIES_QUERY, type EntityHit } from '../lib/search';
import { errorResult } from '../lib/tap-client';
import { addReportSheets, canCreateWorkbook, canInsertSheets, openReportWorkbook, readStamp, swapReportSheets } from '../office/report';
import { h } from './dom';

/**
 * Report: run any Excel-designed report (a workbook template) for a record.
 *   1. Pick the report. The list is grouped by the entity type each report is for.
 *   2. Pick the record, searched within that entity type.
 *   3. The As of and Known dates: today and what Tapestrai knows now, as the app starts,
 *      or the ones on this workbook's Live settings when it already holds a report.
 * Run builds the published template for the record on the server, as the signed-in person,
 * and puts its sheets in Excel: added to this workbook when it holds no report, swapped for
 * the old ones when it holds the same report, and opened as a new workbook when it holds
 * another report.
 */

interface Deps {
  auth: ExcelAuth;
  graphql: GraphQLClient;
  reports: ReportsClient;
  setStatus: (text: string, tone?: 'info' | 'error') => void;
  /** After sheets land in this workbook: write the =TAP cells again and recalculate. */
  afterRun: () => Promise<void>;
}

function message(error: unknown): string {
  const result = errorResult(error);
  return result.ok ? '' : result.message;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function mountReport(container: HTMLElement, deps: Deps): { reload: () => Promise<void> } {
  const { auth, graphql, reports, setStatus } = deps;
  let stamp: ReportStamp | null = null;
  let groups: ReportGroup[] = [];
  let loaded = false;
  let loadError = '';
  let report: ReportChoice | null = null;
  let picked: EntityHit | null = null;
  let confirming = false;
  let busy = false;
  let searchToken = 0;
  /** The dates were set from this workbook or by the person: a reload leaves them. */
  let datesSet = false;

  const now = h('p', { className: 'report-now' });
  const select = h('select', { id: 'report-template' }) as HTMLSelectElement;
  const input = h('input', { id: 'report-record', type: 'search', placeholder: 'Search by name or code', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const results = h('ul', { className: 'results', role: 'listbox', 'aria-label': 'Records to run for' });
  const pickedLine = h('p', { className: 'picked' });
  const asOfInput = h('input', { id: 'report-asof', type: 'date', required: true }) as HTMLInputElement;
  const knownInput = h('input', { id: 'report-known', type: 'date' }) as HTMLInputElement;
  const datesNote = h('p', { className: 'help' });
  const runButton = h('button', { type: 'button', className: 'primary' }, ['Run']) as HTMLButtonElement;
  const note = h('p', { className: 'help' });
  container.hidden = true;

  const can = () => ({ insertSheets: canInsertSheets(), createWorkbook: canCreateWorkbook() });
  const target = (): RunTarget | null => (report ? runTarget(stamp, report.id, can()) : null);
  const typeName = () => (report ? groups.find((g) => g.domainCode === report!.domainCode)?.label ?? report.domainCode : '');

  /** The Known to send: null when it is today or later, which the server reads as what it knows now. */
  const knownToSend = (): string | null => {
    const value = knownInput.value;
    return DATE.test(value) && value < utcToday() ? value : null;
  };

  const setDates = (force = false) => {
    if (datesSet && !force) return;
    asOfInput.value = stamp?.asOf ?? localToday();
    knownInput.value = stamp?.known ?? utcToday();
    datesSet = Boolean(stamp);
  };

  const renderOptions = () => {
    const placeholder = h('option', { value: '' }, [loadError || (loaded ? (groups.length ? 'Pick a report' : 'No Excel reports yet') : 'Loading reports…')]);
    const options: Node[] = [placeholder];
    for (const group of groups) {
      const optgroup = h('optgroup', { label: group.label });
      optgroup.append(...group.reports.map((r) => h('option', { value: r.id }, [r.name])));
      options.push(optgroup);
    }
    select.replaceChildren(...options);
    select.value = report?.id ?? '';
  };

  const render = () => {
    const signedIn = Boolean(auth.email());
    container.hidden = !signedIn;
    if (!signedIn) return;
    now.textContent = stamp
      ? `This workbook holds ${stamp.reportName || 'a report'} for ${stamp.recordName || 'its record'}${stamp.asOf ? `, as of ${stamp.asOf}` : ''}${stamp.known ? `, known at ${stamp.known}` : ''}.`
      : '';
    now.hidden = !stamp;
    const type = typeName();
    input.disabled = !report;
    input.placeholder = report ? `Search ${type.toLowerCase()} by name or code` : 'Pick a report first';
    pickedLine.textContent = picked ? `${picked.entityName} · ${picked.entityCode}` : '';
    datesNote.textContent = knownToSend()
      ? `Figures are read as of ${asOfInput.value || '…'}, as Tapestrai knew them at the end of ${knownInput.value}.`
      : `Figures are read as of ${asOfInput.value || '…'}, as Tapestrai knows them now.`;
    const where = target();
    const runnable = Boolean(report && picked && DATE.test(asOfInput.value) && where && where !== 'none');
    runButton.disabled = busy || !runnable;
    runButton.textContent = confirming
      ? `Replace the report's sheets? Click again`
      : picked ? `Run for ${picked.entityName}` : 'Run';
    note.textContent = !report
      ? ''
      : where === 'add'
        ? "The report's sheets are added to this workbook. Its figures stay live: change As of or Known on its Live settings sheet and click Refresh TAP formulas."
        : where === 'replace'
          ? `This workbook already holds ${stamp?.reportName || 'this report'}: its sheets (${stamp?.sheets.join(', ')}) are built again and replace the ones here. Your own sheets stay, but a formula of yours that points into a report sheet will show #REF!. Excel cannot undo this.`
          : where === 'new'
            ? `The report opens as a new workbook${stamp ? `, because this one already holds ${stamp.reportName || 'another report'}` : ''}. Open the Tapestrai pane there once so its figures stay live.`
            : 'This version of Excel cannot open a report from Tapestrai. Run it from Reports in Tapestrai instead.';
  };

  const loadReports = async () => {
    if (!auth.email()) return;
    try {
      const data = await graphql.request<{
        reportTemplates: Array<{ id: string; name: string; domainCode: string; canvas: string }>;
        domainTypes: Array<{ domainCode: string; domainName: string | null }>;
      }>(EXCEL_REPORTS_QUERY, {});
      groups = groupReports(data.reportTemplates, data.domainTypes);
      loadError = '';
    } catch (error) {
      groups = [];
      loadError = message(error) || 'The reports could not be read.';
    }
    loaded = true;
    if (!report && stamp) report = groups.flatMap((g) => g.reports).find((r) => r.id === stamp!.templateId) ?? null;
    renderOptions();
    render();
  };

  const search = async () => {
    const query = input.value.trim();
    const token = ++searchToken;
    if (query.length < 2 || !report || !auth.email()) { results.replaceChildren(); return; }
    const domain = report.domainCode;
    try {
      const data = await graphql.request<{ searchEntities: EntityHit[] }>(SEARCH_ENTITIES_QUERY, { query, limit: 20, domainCode: domain });
      if (token !== searchToken) return;
      const hits = data.searchEntities.filter((hit) => hit.domainCode.toUpperCase() === domain.toUpperCase());
      results.replaceChildren(...(hits.length
        ? hits.map((hit) => h('li', {}, [
          h('button', { type: 'button', role: 'option', className: 'choice', onClick: () => { picked = hit; confirming = false; results.replaceChildren(); input.value = hit.entityName; render(); } }, [
            h('span', { className: 'code' }, [hit.entityCode]),
            h('span', { className: 'label' }, [hit.entityName]),
            hit.match === 'PARENT' || hit.match === 'RELATED' ? h('span', { className: 'detail' }, [`via ${hit.matchedName ?? ''}`]) : null,
          ]),
        ]))
        : [h('li', { className: 'empty' }, [`No ${typeName().toLowerCase() || 'record'} matches.`])]));
    } catch (error) {
      if (token === searchToken) results.replaceChildren(h('li', { className: 'empty' }, [message(error)]));
    }
  };

  select.addEventListener('change', () => {
    const next = groups.flatMap((g) => g.reports).find((r) => r.id === select.value) ?? null;
    if (picked && next?.domainCode.toUpperCase() !== picked.domainCode.toUpperCase()) {
      picked = null;
      input.value = '';
      results.replaceChildren();
    }
    report = next;
    confirming = false;
    render();
    if (report && !picked) input.focus();
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  input.addEventListener('input', () => {
    picked = null;
    confirming = false;
    render();
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void search(); }, 250);
  });
  for (const dateInput of [asOfInput, knownInput]) {
    dateInput.addEventListener('change', () => { datesSet = true; confirming = false; render(); });
  }

  runButton.addEventListener('click', async () => {
    const where = target();
    if (!report || !picked || busy || !where || where === 'none') return;
    if (where === 'replace' && !confirming) { confirming = true; render(); return; }
    confirming = false;
    busy = true;
    render();
    const chosen = report;
    const record = picked;
    try {
      setStatus(`Building ${chosen.name} for ${record.entityName}…`);
      const file = await reports.buildWorkbook({ templateId: chosen.id, entityId: record.id, asOfDate: asOfInput.value, knowledgeDate: knownToSend() });
      if (where === 'new') {
        setStatus('Opening the report as a new workbook…');
        await openReportWorkbook(file);
        setStatus(`${chosen.name} for ${file.subject.name} opened as a new workbook. Open the Tapestrai pane there once so its figures stay live.`);
      } else {
        setStatus(where === 'replace' ? 'Replacing the report sheets…' : 'Adding the report sheets…');
        if (where === 'replace' && stamp) await swapReportSheets(stamp, file);
        else await addReportSheets(file);
        await deps.afterRun();
        picked = null;
        input.value = '';
        await reload(true);
        setStatus(`${chosen.name} now shows ${file.subject.name}.`);
      }
    } catch (error) {
      setStatus(message(error), 'error');
    } finally {
      busy = false;
      render();
    }
  });

  const reload = async (resetDates = false) => {
    stamp = await readStamp();
    if (stamp && loaded) report = groups.flatMap((g) => g.reports).find((r) => r.id === stamp!.templateId) ?? report;
    setDates(resetDates);
    renderOptions();
    render();
  };

  const label = (step: string, text: string, forId: string) => h('label', { for: forId }, [h('span', { className: 'step' }, [step]), text]);
  container.replaceChildren(
    h('h2', {}, ['Report']),
    now,
    label('1', 'Report', 'report-template'),
    select,
    label('2', 'Record', 'report-record'),
    input,
    pickedLine,
    results,
    h('div', { className: 'report-dates' }, [
      h('div', {}, [label('3', 'As of', 'report-asof'), asOfInput]),
      h('div', {}, [h('label', { for: 'report-known' }, ['Known']), knownInput]),
    ]),
    datesNote,
    h('div', { className: 'actions' }, [runButton]),
    note,
  );
  setDates();
  renderOptions();
  auth.onChange(() => {
    if (auth.email() && !loaded) void loadReports();
    render();
  });
  void loadReports();
  return { reload: () => reload() };
}

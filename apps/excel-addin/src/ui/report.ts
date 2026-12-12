import type { ExcelAuth } from '../lib/auth';
import type { GraphQLClient } from '../lib/graphql';
import type { ReportsClient, ReportStamp } from '../lib/report-run';
import { SEARCH_ENTITIES_QUERY, type EntityHit } from '../lib/search';
import { errorResult } from '../lib/tap-client';
import { canInsertSheets, readStamp, swapReportSheets } from '../office/report';
import { h } from './dom';

/**
 * Report: shown in a workbook the report builder wrote. Pick another record of the
 * same type and Run for it: the report's sheets are built again for that record and
 * replace the old ones; the person's own sheets stay.
 */

interface Deps {
  auth: ExcelAuth;
  graphql: GraphQLClient;
  reports: ReportsClient;
  setStatus: (text: string, tone?: 'info' | 'error') => void;
  /** After the sheets are swapped: write the =TAP cells again and recalculate. */
  afterRun: () => Promise<void>;
}

function message(error: unknown): string {
  const result = errorResult(error);
  return result.ok ? '' : result.message;
}

export function mountReport(container: HTMLElement, deps: Deps): { reload: () => Promise<void> } {
  const { auth, graphql, reports, setStatus } = deps;
  let stamp: ReportStamp | null = null;
  let picked: EntityHit | null = null;
  let confirming = false;
  let busy = false;
  let searchToken = 0;

  const now = h('p', { className: 'report-now' });
  const input = h('input', { id: 'report-record', type: 'search', placeholder: 'Search by name or code', autocomplete: 'off' });
  const results = h('ul', { className: 'results', role: 'listbox', 'aria-label': 'Records to run for' });
  const pickedLine = h('p', { className: 'picked' });
  const runButton = h('button', { type: 'button', className: 'primary' }, ['Run']);
  const note = h('p', { className: 'help' });
  container.hidden = true;

  const render = () => {
    if (!stamp) { container.hidden = true; return; }
    container.hidden = false;
    now.textContent = `${stamp.reportName || 'This report'} for ${stamp.recordName || 'its record'}${stamp.asOf ? `, as of ${stamp.asOf}` : ''}.`;
    pickedLine.textContent = picked ? `${picked.entityName} · ${picked.entityCode}` : '';
    runButton.textContent = confirming ? `Replace the report's sheets? Click again` : picked ? `Run for ${picked.entityName}` : 'Run';
    runButton.disabled = busy || !picked || !auth.email() || !canInsertSheets();
    note.textContent = canInsertSheets()
      ? `The report's sheets (${stamp.sheets.join(', ')}) are built again for the record you pick, at the As of on Live settings, and replace the ones here. Your own sheets stay, but a formula of yours that points into a report sheet will show #REF!. Excel cannot undo this.`
      : 'This version of Excel cannot insert sheets from Tapestry (it needs Excel 2021 or Microsoft 365). Run the report for another record from Reports in Tapestry instead.';
  };

  const search = async () => {
    const query = input.value.trim();
    const token = ++searchToken;
    if (query.length < 2 || !stamp || !auth.email()) { results.replaceChildren(); return; }
    try {
      const data = await graphql.request<{ searchEntities: EntityHit[] }>(SEARCH_ENTITIES_QUERY, { query, limit: 20, domainCode: stamp.recordType || null });
      if (token !== searchToken) return;
      const hits = data.searchEntities.filter((hit) => !stamp!.recordType || hit.domainCode.toUpperCase() === stamp!.recordType.toUpperCase());
      results.replaceChildren(...(hits.length
        ? hits.map((hit) => h('li', {}, [
          h('button', { type: 'button', role: 'option', className: 'choice', onClick: () => { picked = hit; confirming = false; results.replaceChildren(); input.value = hit.entityName; render(); } }, [
            h('span', { className: 'code' }, [hit.entityCode]),
            h('span', { className: 'label' }, [hit.entityName]),
            hit.match === 'PARENT' || hit.match === 'RELATED' ? h('span', { className: 'detail' }, [`via ${hit.matchedName ?? ''}`]) : null,
          ]),
        ]))
        : [h('li', { className: 'empty' }, [`No ${stamp.recordType.toLowerCase() || 'record'} matches.`])]));
    } catch (error) {
      if (token === searchToken) results.replaceChildren(h('li', { className: 'empty' }, [message(error)]));
    }
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  input.addEventListener('input', () => {
    picked = null;
    confirming = false;
    render();
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void search(); }, 250);
  });

  runButton.addEventListener('click', async () => {
    if (!stamp || !picked || busy) return;
    if (!confirming) { confirming = true; render(); return; }
    confirming = false;
    busy = true;
    render();
    const target = picked;
    try {
      setStatus(`Building ${stamp.reportName || 'the report'} for ${target.entityName}…`);
      const file = await reports.buildWorkbook({ templateId: stamp.templateId, entityId: target.id, asOfDate: stamp.asOf ?? new Date().toISOString().slice(0, 10) });
      setStatus('Replacing the report sheets…');
      await swapReportSheets(stamp, file);
      await deps.afterRun();
      picked = null;
      input.value = '';
      await reload();
      setStatus(`${stamp?.reportName || 'The report'} now shows ${file.subject.name}.`);
    } catch (error) {
      setStatus(message(error), 'error');
    } finally {
      busy = false;
      render();
    }
  });

  const reload = async () => {
    stamp = await readStamp();
    render();
  };

  container.replaceChildren(
    h('h2', {}, ['Report']),
    now,
    h('label', { for: 'report-record' }, ['Run for another record']),
    input,
    pickedLine,
    results,
    h('div', { className: 'actions' }, [runButton]),
    note,
  );
  auth.onChange(render);
  return { reload };
}

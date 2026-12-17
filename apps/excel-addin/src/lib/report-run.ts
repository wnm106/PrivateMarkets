import type { ExcelAuth } from './auth';
import { SignedOutError } from './auth';

export { readReportStamp, SETTINGS_SHEET_NAME, type ReportStamp } from '@tapestrai/graphql/src/lib/report-workbook-stamp';

/**
 * Report (docs/EXCEL_ADDIN.md): pick an Excel-designed report, the record to run it for and
 * the As of and Known dates, and the server builds the published workbook template for that
 * record. A report workbook carries the template and record it was built from on its Live
 * settings sheet, so running it again swaps the report's sheets for the new ones and leaves
 * the person's own sheets alone. Pure, apart from the request.
 */

export interface WorkbookFile {
  subject: { id: string; code: string; name: string; domain: string };
  asOfDate: string;
  fileName: string;
  xlsx: string;
  sheets: string[];
}

export interface SheetSwap {
  /** The report's sheets now in the workbook, to delete. */
  remove: string[];
  /** Where the new sheets go: where the old report's first sheet was. */
  position: { type: 'Beginning' } | { type: 'After'; relativeTo: string };
  /** Excel keeps at least one sheet: add a placeholder while the report has every sheet. */
  needsPlaceholder: boolean;
  /** New sheets whose names a sheet of the person's own already has. */
  clashes: string[];
}

const lower = (name: string) => name.toLowerCase();

/** How to swap the old report's sheets for the new report's, given the workbook's sheets in order. */
export function planSheetSwap(existing: string[], oldReport: string[], newReport: string[]): SheetSwap {
  const old = new Set(oldReport.map(lower));
  const remove = existing.filter((name) => old.has(lower(name)));
  const kept = existing.filter((name) => !old.has(lower(name)));
  const keptLower = new Set(kept.map(lower));
  const clashes = newReport.filter((name) => keptLower.has(lower(name)));
  const first = existing.findIndex((name) => old.has(lower(name)));
  let before: string | null = null;
  if (first > 0) {
    for (let i = first - 1; i >= 0; i -= 1) {
      if (!old.has(lower(existing[i]))) { before = existing[i]; break; }
    }
  } else if (first < 0 && kept.length) {
    before = kept[kept.length - 1];
  }
  return {
    remove,
    position: before ? { type: 'After', relativeTo: before } : { type: 'Beginning' },
    needsPlaceholder: kept.length === 0,
    clashes,
  };
}

/** The workbook reports a person can run, and the names of the entity types they are for. */
export const EXCEL_REPORTS_QUERY = `query ExcelReports {
  reportTemplates { id code name domainCode canvas }
  domainTypes { domainCode domainName }
}`;

export interface ReportChoice {
  id: string;
  name: string;
  domainCode: string;
}

export interface ReportGroup {
  domainCode: string;
  /** The entity type's name, as the app shows it. */
  label: string;
  reports: ReportChoice[];
}

/**
 * The Excel-designed reports (workbook templates), grouped by the entity type each is
 * run for, groups and reports in name order. Documents and decks are left out: they have
 * no sheets to put in a workbook.
 */
export function groupReports(
  templates: Array<{ id: string; name: string; domainCode: string; canvas: string }>,
  domainTypes: Array<{ domainCode: string; domainName: string | null }>,
): ReportGroup[] {
  const names = new Map(domainTypes.map((d) => [d.domainCode.toUpperCase(), d.domainName || d.domainCode]));
  const groups = new Map<string, ReportGroup>();
  for (const t of templates) {
    if (t.canvas !== 'workbook') continue;
    const code = t.domainCode.toUpperCase();
    const group = groups.get(code) ?? { domainCode: t.domainCode, label: names.get(code) ?? t.domainCode, reports: [] };
    group.reports.push({ id: t.id, name: t.name, domainCode: t.domainCode });
    groups.set(code, group);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const out = [...groups.values()];
  for (const g of out) g.reports.sort((a, b) => byName(a.name, b.name));
  return out.sort((a, b) => byName(a.label, b.label));
}

/**
 * Where a run's sheets go.
 *   add:     this workbook holds no report, so the report's sheets are added to it.
 *   replace: this workbook holds the same report, so its sheets are swapped for the new ones.
 *   new:     this workbook holds another report, so the run opens in a new workbook.
 *   none:    this Excel can do neither.
 */
export type RunTarget = 'add' | 'replace' | 'new' | 'none';

export function runTarget(
  stamp: { templateId: string } | null,
  templateId: string,
  can: { insertSheets: boolean; createWorkbook: boolean },
): RunTarget {
  if (can.insertSheets && !stamp) return 'add';
  if (can.insertSheets && stamp && stamp.templateId === templateId) return 'replace';
  return can.createWorkbook ? 'new' : 'none';
}

/** Today as YYYY-MM-DD in the person's own time zone, as the app's As Of starts. */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The app's Known when nobody has changed it: the UTC day, which the server reads as what it knows now. */
export function utcToday(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The report routes, as the signed-in person. */
export class ReportsClient {
  constructor(
    private readonly endpoint: string,
    private readonly auth: Pick<ExcelAuth, 'getAccessToken'>,
    private readonly fetchImpl: Fetch = (input, init) => fetch(input, init),
  ) {}

  /** Known is YYYY-MM-DD, or null for what Tapestrai knows now. */
  async buildWorkbook(input: { templateId: string; entityId: string; asOfDate: string; knowledgeDate?: string | null }): Promise<WorkbookFile> {
    let token = await this.auth.getAccessToken();
    if (!token) throw new SignedOutError();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(this.endpoint, {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: 'workbook', ...input }),
        });
      } catch {
        throw new Error('Tapestrai could not be reached.');
      }
      if (response.status === 401 && attempt === 0) {
        token = await this.auth.getAccessToken(true);
        if (!token) break;
        continue;
      }
      const body = await response.json().catch(() => null) as (WorkbookFile & { error?: string }) | null;
      if (!response.ok || !body?.xlsx) throw new Error(body?.error || `Tapestrai returned ${response.status}.`);
      return body;
    }
    throw new SignedOutError('Your Tapestrai sign-in has ended. Open the Tapestrai pane and sign in again.');
  }
}
